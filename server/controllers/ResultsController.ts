import { Request, Response } from 'express';
import { supabase } from '../lib/supabase';

export class ResultsController {
  /**
   * Get all course results for the user
   * GET /api/results/courses
   */
  static async getCourseResults(req: Request, res: Response) {
    try {
      const userId = req.user?.id;

      const { data, error } = await supabase
        .from('course_performance')
        .select('*')
        .eq('user_id', userId)
        .order('last_studied_at', { ascending: false, nullsFirst: false });

      if (error) throw error;

      return res.json(data || []);
    } catch (error) {
      console.error('Get course results error:', error);
      return res.status(500).json({ message: 'Failed to fetch course results' });
    }
  }

  /**
   * Get module results for a specific course
   * GET /api/results/courses/:courseId/modules
   */
  static async getModuleResults(req: Request, res: Response) {
    try {
      const { courseId } = req.params;
      const userId = req.user?.id;

      const [{ data, error }, { data: order }] = await Promise.all([
        supabase
          .from('module_performance')
          .select('*')
          .eq('course_id', courseId)
          .eq('user_id', userId),
        // The view has no module_order; ordering by module_id (a UUID) shuffled modules.
        supabase
          .from('modules')
          .select('id, module_order')
          .eq('course_id', courseId),
      ]);

      if (error) throw error;

      const position = new Map((order || []).map((m: any) => [m.id, m.module_order]));
      const sorted = (data || [])
        .map((m: any) => ({ ...m, module_order: position.get(m.module_id) ?? null }))
        .sort((a: any, b: any) => (a.module_order ?? Infinity) - (b.module_order ?? Infinity));

      return res.json(sorted);
    } catch (error) {
      console.error('Get module results error:', error);
      return res.status(500).json({ message: 'Failed to fetch module results' });
    }
  }

  /**
   * Get test result details
   * GET /api/tests/:testId/result
   */
  static async getTestResult(req: Request, res: Response) {
    try {
      const { testId } = req.params;
      const userId = req.user?.id;

      const { data, error } = await supabase
        .from('test_results')
        .select('*')
        .eq('test_id', testId)
        .eq('user_id', userId)
        .single();

      if (error || !data) {
        return res.status(404).json({ message: 'Test result not found' });
      }

      // Parse JSON fields if they are strings
      const result = {
        ...data,
        weak_areas: typeof data.weak_areas === 'string' ? JSON.parse(data.weak_areas) : data.weak_areas,
        strong_areas: typeof data.strong_areas === 'string' ? JSON.parse(data.strong_areas) : data.strong_areas,
      };

      return res.json(result);
    } catch (error) {
      console.error('Get test result error:', error);
      return res.status(500).json({ message: 'Failed to fetch test result' });
    }
  }

  /**
   * Get questions for a test
   * GET /api/tests/:testId/questions
   */
  static async getTestQuestions(req: Request, res: Response) {
    try {
      const { testId } = req.params;
      const userId = req.user?.id;

      // Verify test ownership
      const { data: test, error: testError } = await supabase
        .from('tests')
        .select('id')
        .eq('id', testId)
        .eq('user_id', userId)
        .single();

      if (testError || !test) {
        return res.status(404).json({ message: 'Test not found' });
      }

      const { data, error } = await supabase
        .from('questions')
        .select('id, test_id, question_text, question_type, options, correct_answer, explanation, question_order')
        .eq('test_id', testId)
        .order('question_order');

      if (error) throw error;

      // Parse options if they are strings
      const questions = (data || []).map(q => ({
        ...q,
        options: typeof q.options === 'string' ? JSON.parse(q.options) : q.options
      }));

      return res.json(questions);
    } catch (error) {
      console.error('Get test questions error:', error);
      return res.status(500).json({ message: 'Failed to fetch questions' });
    }
  }

  /**
   * Get user answers for a test
   * GET /api/tests/:testId/answers
   */
  static async getTestAnswers(req: Request, res: Response) {
    try {
      const { testId } = req.params;
      const userId = req.user?.id;

      const { data, error } = await supabase
        .from('user_answers')
        .select('*')
        .eq('test_id', testId)
        .eq('user_id', userId);

      if (error) throw error;

      return res.json(data || []);
    } catch (error) {
      console.error('Get test answers error:', error);
      return res.status(500).json({ message: 'Failed to fetch answers' });
    }
  }

  /**
   * Get statistics for a test (module and course averages)
   * GET /api/tests/:testId/stats
   */
  static async getTestStats(req: Request, res: Response) {
    try {
      const { testId } = req.params;
      const userId = req.user?.id;

      // Get test to find module and course, verify ownership
      const { data: test } = await supabase
        .from('tests')
        .select('module_id')
        .eq('id', testId)
        .eq('user_id', userId)
        .single();

      if (!test) {
        return res.status(404).json({ message: 'Test not found' });
      }

      // Get module stats
      const { data: moduleStats } = await supabase
        .rpc('get_module_statistics', {
          p_module_id: test.module_id,
          p_user_id: userId,
        });

      // Get module to find course
      const { data: module } = await supabase
        .from('modules')
        .select('course_id')
        .eq('id', test.module_id)
        .single();

      // Get course stats
      const { data: courseStats } = await supabase
        .from('course_performance')
        .select('*')
        .eq('course_id', module?.course_id)
        .eq('user_id', userId)
        .single();

      return res.json({
        module: moduleStats?.[0] || null,
        course: courseStats || null,
      });
    } catch (error) {
      console.error('Get test stats error:', error);
      return res.status(500).json({ message: 'Failed to fetch statistics' });
    }
  }
}
