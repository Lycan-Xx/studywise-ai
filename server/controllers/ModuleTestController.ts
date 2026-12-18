import { Request, Response } from 'express';
import { supabase } from '../lib/supabase';
import { aiService, AIUnavailableError, type ExamPattern } from '../services/AIService';
import { analyseTest } from '../services/analysis/TestAnalysis.js';

export class ModuleTestController {
  /**
   * Generate a test for a specific module
   * POST /api/courses/:courseId/modules/:moduleId/test/generate
   */
  static async generateModuleTest(req: Request, res: Response) {
    try {
      const { courseId, moduleId } = req.params;
      const userId = req.user?.id;

      if (!userId) {
        return res.status(401).json({ message: 'Unauthorized' });
      }

      // Get user preferences (with fallback to defaults)
      const { data: profile, error: profileError } = await supabase
        .from('user_profiles')
        .select('default_question_type, default_difficulty, default_questions_per_module')
        .eq('id', userId)
        .single();

      // Use defaults if profile is missing
      const preferences = profile || {
        default_question_type: 'mcq',
        default_difficulty: 'medium',
        default_questions_per_module: 5
      };

      // Verify course ownership before accessing module
      const { data: course, error: courseError } = await supabase
        .from('courses')
        .select('id, user_context, exam_pattern')
        .eq('id', courseId)
        .eq('user_id', userId)
        .single();

      if (courseError || !course) {
        console.error(`❌ Course not found or unauthorized: ${courseId}`, courseError);
        return res.status(404).json({ message: 'Course not found' });
      }

      // Get module content
      console.log(`🔍 Generating test for module: ${moduleId} (User: ${userId})`);
      const { data: module, error: moduleError } = await supabase
        .from('modules')
        .select('content, title')
        .eq('id', moduleId)
        .eq('course_id', courseId)
        .single();

      if (moduleError || !module) {
        console.error(`❌ Module not found: ${moduleId}`, moduleError);
        return res.status(404).json({ message: 'Module not found' });
      }

      console.log(`✅ Module found: ${module.title}. Parsing preferences...`);

      // Generate questions using AI
      const pattern = (course.exam_pattern ?? null) as ExamPattern | null;
      // A past paper's type mix wins; otherwise follow the student's preference
      const patternTypes = pattern
        ? Array.from(new Set(pattern.sections.map((s) => s.questionType)))
        : [];
      const questionTypes = patternTypes.length
        ? patternTypes
        : preferences.default_question_type === 'mixed'
        ? ['multiple-choice', 'true-false']
        : preferences.default_question_type === 'mcq'
        ? ['multiple-choice']
        : ['true-false'];

      const aiResponse = await aiService.generateQuestions({
        content: module.content,
        difficulty: preferences.default_difficulty,
        questionCount: preferences.default_questions_per_module,
        questionTypes,
        instructions: course.user_context,
        // For a module quiz the pattern shapes style and types, not the whole-exam structure
        pattern,
        patternMode: 'style',
        avoidQuestions: pattern?.originalQuestions ?? [],
      });

      // Create test record
      const { data: test, error: testError } = await supabase
        .from('tests')
        .insert({
          module_id: moduleId,
          course_id: courseId,
          user_id: userId,
          question_count: aiResponse.questions.length,
          question_type: preferences.default_question_type,
          difficulty: preferences.default_difficulty,
          status: 'generated',
        })
        .select()
        .single();

      if (testError || !test) {
        throw new Error('Failed to create test');
      }

      // Insert questions
      const questionsToInsert = aiResponse.questions.map((q, index) => {
        // Robust mapping for different AI response variations
        const questionText = q.question || '';
        const correctAnswer = q.correctAnswer || '';
        const options = q.options || [];
        const type = q.type || 'multiple-choice';
        
        return {
          test_id: test.id,
          question_text: questionText,
          question_type: type === 'multiple-choice' ? 'mcq' : 'true_false',
          question_order: index + 1,
          options: options.length > 0 ? JSON.stringify(options) : null,
          correct_answer: correctAnswer,
          source_text: q.sourceText || '',
          source_offset: q.sourceOffset || 0,
          explanation: q.explanation || '',
        };
      });

      const { error: questionsError } = await supabase
        .from('questions')
        .insert(questionsToInsert);

      if (questionsError) {
        throw questionsError;
      }

      const { data: dbQuestions, error: fetchError } = await supabase
        .from('questions')
        .select('*')
        .eq('test_id', test.id)
        .order('question_order');

      if (fetchError) throw fetchError;

      // Map back to frontend Question format
      const formattedQuestions = dbQuestions.map(q => ({
        id: q.id,
        question: q.question_text,
        type: q.question_type === 'mcq' ? 'multiple-choice' : 'true-false',
        options: typeof q.options === 'string' ? JSON.parse(q.options) : q.options,
        correctAnswer: q.correct_answer,
        explanation: q.explanation,
        sourceText: q.source_text
      }));

      return res.json({
        test,
        questions: formattedQuestions
      });
    } catch (error) {
      console.error('Generate module test error:', error);
      return res.status(error instanceof AIUnavailableError ? 503 : 500).json({
        message: error instanceof Error ? error.message : 'Failed to generate test'
      });
    }
  }

  /**
   * Generate an exam for an entire course
   * POST /api/courses/:courseId/exam/generate
   */
  static async generateCourseExam(req: Request, res: Response) {
    try {
      const { courseId } = req.params;
      const userId = req.user?.id;

      if (!userId) {
        return res.status(401).json({ message: 'Unauthorized' });
      }

      // Get user preferences (with fallback to defaults)
      const { data: profile } = await supabase
        .from('user_profiles')
        .select('default_question_type, default_difficulty')
        .eq('id', userId)
        .single();

      const preferences = profile || {
        default_question_type: 'mcq',
        default_difficulty: 'medium'
      };

      // Get course metadata (no longer need source_content — we sample per module instead)
      const { data: course } = await supabase
        .from('courses')
        .select('id, title, user_context, exam_pattern')
        .eq('id', courseId)
        .eq('user_id', userId)
        .single();

      if (!course) {
        return res.status(404).json({ message: 'Course not found' });
      }

      // FIX 3: Generate exam questions proportionally from every module instead of dumping the
      // entire raw source_content into a single AI call.
      //
      // Why the old approach was bad:
      //   - Sending 60 K+ chars of raw source in one shot biases the model toward content it
      //     reads first (primacy/recency effect), so early modules were over-represented.
      //   - It was the most expensive single API call in the whole pipeline.
      //
      // New approach: fetch all modules → generate ceil(20 / N) questions per module in
      // parallel → shuffle → trim to 20. This guarantees proportional coverage at lower cost.
      // When the course has a past-paper pattern, the paper's structure takes priority
      // and one pattern-guided call covers the combined modules instead.

      const EXAM_TOTAL = 20;
      const pattern = (course.exam_pattern ?? null) as ExamPattern | null;

      const preferenceTypes = preferences.default_question_type === 'mixed'
        ? ['multiple-choice', 'true-false']
        : preferences.default_question_type === 'mcq'
        ? ['multiple-choice']
        : ['true-false'];

      const { data: modules, error: modulesError } = await supabase
        .from('modules')
        .select('id, title, content')
        .eq('course_id', courseId)
        .order('module_order');

      if (modulesError || !modules || modules.length === 0) {
        return res.status(404).json({ message: 'No modules found for this course' });
      }

      let examQuestions: any[];

      if (pattern) {
        // Follow the paper's exact section structure, types and counts, using
        // the whole course's material as the source of fresh questions.
        const totalFromPattern =
          pattern.totalQuestions > 0 ? Math.min(Math.max(pattern.totalQuestions, 1), 60) : EXAM_TOTAL;
        const patternTypes = Array.from(new Set(pattern.sections.map((s) => s.questionType)));
        const questionTypes = patternTypes.length ? patternTypes : preferenceTypes;
        const combined = modules.map((m) => `## ${m.title}\n${m.content}`).join('\n\n');

        console.log(
          `📝 Pattern-guided exam: ${totalFromPattern} questions in ${pattern.sections.length} section(s) ` +
            `from ${modules.length} module(s)`
        );

        const response = await aiService.generateQuestions({
          content: combined,
          difficulty: preferences.default_difficulty,
          questionCount: totalFromPattern,
          questionTypes,
          subject: course.title,
          instructions: course.user_context,
          pattern,
          patternMode: 'structure',
          avoidQuestions: pattern.originalQuestions,
        });
        examQuestions = response.questions;
      } else {
        const questionsPerModule = Math.ceil(EXAM_TOTAL / modules.length);

        console.log(
          `📝 Exam generation: ${modules.length} modules × ~${questionsPerModule} questions each → trim to ${EXAM_TOTAL}`
        );

        // Run all module question-generation calls in parallel to keep latency low
        const perModuleResults = await Promise.allSettled(
          modules.map((mod) =>
            aiService.generateQuestions({
              content: mod.content,
              difficulty: preferences.default_difficulty,
              questionCount: questionsPerModule,
              questionTypes: preferenceTypes,
              subject: mod.title, // scopes the AI to the module's topic
              instructions: course.user_context,
            })
          )
        );

        // Collect all questions; log any per-module failures but don't abort the whole exam
        const allQuestions: any[] = [];
        perModuleResults.forEach((result, idx) => {
          if (result.status === 'fulfilled') {
            allQuestions.push(...result.value.questions);
          } else {
            console.warn(`⚠️  Module ${modules[idx].title} question generation failed:`, result.reason);
          }
        });

        // Shuffle for variety then cap to EXAM_TOTAL
        examQuestions = allQuestions.sort(() => Math.random() - 0.5).slice(0, EXAM_TOTAL);
      }

      if (examQuestions.length === 0) {
        throw new AIUnavailableError(
          'The AI service is temporarily unavailable, so the exam could not be generated. Please try again in a minute.'
        );
      }

      const aiResponse = { questions: examQuestions };

      // Create test record
      const { data: test, error: testError } = await supabase
        .from('tests')
        .insert({
          user_id: userId,
          course_id: courseId,
          question_count: aiResponse.questions.length,
          question_type: preferences.default_question_type,
          difficulty: preferences.default_difficulty,
          status: 'generated',
          is_exam: true
        })
        .select()
        .single();

      if (testError || !test) {
        throw new Error('Failed to create exam');
      }

      // Insert questions
      const questionsToInsert = aiResponse.questions.map((q, index) => {
        const questionText = q.question || '';
        const correctAnswer = q.correctAnswer || '';
        const options = q.options || [];
        const type = q.type || 'multiple-choice';

        return {
          test_id: test.id,
          question_text: questionText,
          question_type: type === 'multiple-choice' ? 'mcq' : 'true_false',
          question_order: index + 1,
          options: options.length > 0 ? JSON.stringify(options) : null,
          correct_answer: correctAnswer,
          source_text: q.sourceText || '',
          source_offset: q.sourceOffset || 0,
          explanation: q.explanation || '',
        };
      });

      const { error: questionsError } = await supabase
        .from('questions')
        .insert(questionsToInsert);

      if (questionsError) {
        throw questionsError;
      }

      const { data: dbQuestions, error: fetchError } = await supabase
        .from('questions')
        .select('*')
        .eq('test_id', test.id)
        .order('question_order');

      if (fetchError) throw fetchError;

      // Map back to frontend Question format
      const formattedQuestions = dbQuestions.map(q => ({
        id: q.id,
        question: q.question_text,
        type: q.question_type === 'mcq' ? 'multiple-choice' : 'true-false',
        options: typeof q.options === 'string' ? JSON.parse(q.options) : q.options,
        correctAnswer: q.correct_answer,
        explanation: q.explanation,
        sourceText: q.source_text
      }));

      return res.json({
        test,
        questions: formattedQuestions
      });
    } catch (error) {
      console.error('Generate course exam error:', error);
      return res.status(error instanceof AIUnavailableError ? 503 : 500).json({
        message: error instanceof Error ? error.message : 'Failed to generate exam'
      });
    }
  }

  /**
   * Submit test answers and create result
   * POST /api/tests/:testId/submit
   * Body: { answers: {questionId: answer}, timeSpent: seconds,
   *         questionTimes?: {questionId: seconds}, flagged?: questionId[] }
   *
   * Replies as soon as the score is saved; the AI analysis then starts in the
   * background, and the summary page picks it up (insights_status).
   */
  static async submitTest(req: Request, res: Response) {
    try {
      const { testId } = req.params;
      const { answers = {}, timeSpent = 0, questionTimes = {}, flagged = [] } = req.body ?? {};
      const userId = req.user?.id;

      // Independent reads in parallel: each is a round trip to the database
      const [{ data: test }, { data: questions }, { data: existingResult }] = await Promise.all([
        supabase.from('tests').select('id, module_id, course_id').eq('id', testId).eq('user_id', userId).single(),
        supabase.from('questions').select('id, correct_answer').eq('test_id', testId).order('question_order'),
        // A test is submitted once. A repeated submit (double click, retry after
        // a dropped connection) gets the original result back.
        supabase.from('test_results').select('*').eq('test_id', testId).eq('user_id', userId).maybeSingle(),
      ]);

      if (!test) {
        return res.status(404).json({ message: 'Test not found' });
      }
      if (!questions?.length) {
        return res.status(404).json({ message: 'Questions not found' });
      }
      if (existingResult) {
        return res.json({ result: existingResult, testId });
      }

      const flaggedSet = new Set<string>(Array.isArray(flagged) ? flagged.map(String) : []);
      const averageTime = Math.round(Number(timeSpent) / questions.length) || 0;
      let correctCount = 0;
      const userAnswersToInsert = questions.map((question: any) => {
        const userAnswer = answers[question.id];
        const isCorrect = String(userAnswer || '').trim().toLowerCase() === String(question.correct_answer || '').trim().toLowerCase();
        if (isCorrect) correctCount++;
        const seconds = Number(questionTimes?.[question.id]);
        return {
          test_id: testId,
          question_id: question.id,
          user_id: userId,
          user_answer: userAnswer || '',
          is_correct: isCorrect,
          // Real time on this question when the client measured it (older clients send only the total)
          time_spent_seconds: Number.isFinite(seconds) && seconds >= 0 ? Math.round(seconds) : averageTime,
          flagged: flaggedSet.has(question.id),
        };
      });

      // Create the result first: the unique index on test_results.test_id makes
      // this the step that decides which of two simultaneous submits wins.
      const { data: result, error: resultError } = await supabase
        .from('test_results')
        .insert({
          test_id: testId,
          module_id: test.module_id,
          course_id: test.course_id ?? null,
          user_id: userId,
          total_questions: questions.length,
          correct_answers: correctCount,
          score_percentage: (correctCount / questions.length) * 100,
          total_time_seconds: timeSpent,
          average_time_per_question: timeSpent / questions.length,
          insights_status: 'pending',
        })
        .select()
        .single();

      if (resultError) {
        if (resultError.code === '23505') {
          // Lost the race to a simultaneous submit of the same test
          const { data: winner } = await supabase.from('test_results').select('*').eq('test_id', testId).single();
          if (winner) return res.json({ result: winner, testId });
        }
        console.error('Failed to insert test result:', resultError);
        throw new Error('Failed to create test result');
      }

      const [{ error: answersError }] = await Promise.all([
        supabase.from('user_answers').insert(userAnswersToInsert),
        supabase.from('tests').update({ status: 'completed', completed_at: new Date().toISOString() }).eq('id', testId),
      ]);
      if (answersError) {
        // The score is already saved; only the per-question review is affected
        console.error('Failed to save answers for test', testId, answersError);
      }

      res.json({ result, testId });

      // After replying: the analysis needs the saved answers, and takes a few seconds
      void analyseTest(testId, userId!).catch((err) => console.error('Analysis failed for test', testId, err));
    } catch (error) {
      console.error('Submit test error:', error);
      return res.status(500).json({ message: 'Failed to submit test' });
    }
  }

  /**
   * Get (or regenerate) the AI analysis of a test result.
   * POST /api/tests/:testId/insights/request
   * Joins the analysis already running for this test, if any.
   */
  static async requestInsights(req: Request, res: Response) {
    try {
      const { testId } = req.params;
      const userId = req.user?.id;

      const { data: existing } = await supabase
        .from('test_results')
        .select('id')
        .eq('test_id', testId)
        .eq('user_id', userId)
        .maybeSingle();
      if (!existing) {
        return res.status(404).json({ message: 'Test result not found' });
      }

      const analysis = await analyseTest(testId, userId!);
      if (!analysis) throw new Error('Analysis could not be generated');

      const { data: updatedResult } = await supabase.from('test_results').select('*').eq('id', existing.id).single();
      return res.json(updatedResult);
    } catch (error) {
      console.error('Request insights error:', error);
      return res.status(500).json({ message: 'Failed to generate insights' });
    }
  }
}
