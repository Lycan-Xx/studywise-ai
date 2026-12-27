import { gapsFor } from '../services/topicWeights.js';
import { studyView } from '../services/studyView.js';
import { courseQuestionSettings, questionSettings, readQuestionChanges } from '../services/questionSettings.js';
import { Request, Response } from 'express';
import { supabase } from '../lib/supabase';
import { aiService } from '../services/AIService';
import { formatCourse, needsFormatting, tidyText } from '../services/formatting/ModuleFormatter.js';
import { rebuildCourse, rebuildStatus, courseResultCount, RebuildError, MIGRATION_NEEDED } from '../services/CourseRebuild.js';
import { isModuleLength, type ModuleLength } from '../services/moduleSplitter.js';
import { addSource, ensureSources, listSources, readNewSource, removeSource, MAX_SOURCES } from '../services/CourseSources.js';
import { buildPastPaperModules, markFirstSourceKind, saveExamPattern, sourceKindFrom } from '../services/PastPaper.js';
import { publishCourseProgress, type CourseProgress } from '../services/CourseProgress.js';

/** Longest course title and instructions accepted */
const TITLE_MAX = 150;
const CONTEXT_MAX = 2000;

/** The app's id for a generation request, used to match its live progress messages */
function progressIdFrom(body: any): string | undefined {
  const id = body?.progress_id;
  return typeof id === 'string' && id.trim() ? id.trim().slice(0, 64) : undefined;
}

function sendRebuildError(res: Response, error: unknown, fallback: string) {
  if (error instanceof RebuildError) return res.status(error.status).json({ message: error.message });
  console.error(`${fallback}:`, error);
  return res.status(500).json({ message: fallback });
}

/**
 * Course fields the app uses. Leaves out the uploaded document (source_content)
 * and its search index: they can be hundreds of KB per course and the app never
 * shows them.
 */
const COURSE_COLUMNS =
  'id, user_id, title, description, source_filename, source_file_type, user_context, parsing_status, ' +
  'parsing_error, used_fallback, total_modules, created_at, updated_at, last_studied_at, heading_detection_method, ' +
  'exam_pattern';

/** A course row as sent to the app (see COURSE_COLUMNS) */
function forClient<T extends Record<string, any> | null | undefined>(course: T): T {
  if (!course) return course;
  const { source_content, search_vector, detected_headings, ...rest } = course as Record<string, any>;
  return rest as T;
}

/**
 * A module as sent to the app: only the text to display. The original text
 * stays on the server (questions are matched against it); the formatted
 * version, once ready, replaces the code-tidied one.
 */
function moduleForClient(m: any, formattingSupported: boolean) {
  const { content, formatted_content, ...rest } = m;
  return {
    ...rest,
    format_status: formattingSupported && needsFormatting(m) ? 'pending' : m.format_status ?? null,
    display_content: formatted_content || tidyText(content ?? ''),
  };
}



export class CourseController {
  /**
   * Generate a new course from uploaded content
   * POST /api/courses/generate
   */
  static async generateCourse(req: Request, res: Response) {
    try {
      const { filename, file_type, content, user_context, detected_headings, heading_detection_method } = req.body;
      const userId = req.user?.id;

      if (!userId) {
        return res.status(401).json({ message: 'Unauthorized' });
      }

      if (!filename || !file_type || !content) {
        return res.status(400).json({ message: 'Missing required fields' });
      }

      // Create course record with pending status
      console.log('Creating course for user:', userId);
      console.log('Course data:', {
        user_id: userId,
        title: filename.replace(/\.[^/.]+$/, ''),
        source_filename: filename,
        source_file_type: file_type,
        content_length: content.length,
        user_context: user_context || null,
      });

      const { data: course, error: courseError } = await supabase
        .from('courses')
        .insert({
          user_id: userId,
          title: filename.replace(/\.[^/.]+$/, ''),
          source_filename: filename,
          source_file_type: file_type,
          source_content: content,
          user_context: user_context || null,
          parsing_status: 'processing',
          // Store heading hints so retryGeneration can use the same structural data
          detected_headings: detected_headings || [],
          heading_detection_method: heading_detection_method || 'none',
        })
        .select()
        .single();

      if (courseError) {
        console.error('Supabase error creating course:', courseError);
        throw new Error(`Failed to create course: ${courseError.message}`);
      }

      if (!course) {
        throw new Error('Failed to create course: No data returned');
      }

      console.log('Course created successfully:', course.id);

      // Parse content into modules using AI
      const kind = sourceKindFrom(req.body);
      const progressId = progressIdFrom(req.body);
      const onProgress = (progress: CourseProgress) => publishCourseProgress(userId, course.id, progressId, progress);
      try {
        let modules: any[];
        if (kind === 'past_paper') {
          // A past paper has no explanations: read its structure, then write
          // study notes per topic. The pattern shapes every future test.
          const paper = await buildPastPaperModules({
            courseId: course.id,
            content,
            filename,
            context: user_context || null,
            onProgress,
          });
          modules = paper.modules;
          await saveExamPattern(course.id, paper.pattern);
        } else {
          modules = await aiService.parseContentIntoModules({
            content,
            context: user_context,
            courseId: course.id,
            detectedHeadings: detected_headings || [],
            headingDetectionMethod: heading_detection_method || 'none',
            onProgress,
          });
        }

        // Insert modules
        const { error: modulesError } = await supabase
          .from('modules')
          .insert(modules);

        if (modulesError) throw modulesError;
        await ensureSources(course.id).catch((err) => console.warn('Could not record the course source:', err?.message ?? err));
        if (kind === 'past_paper') await markFirstSourceKind(course.id, 'past_paper');

        // Update course status
        await supabase
          .from('courses')
          .update({
            parsing_status: 'completed',
            total_modules: modules.length,
            used_fallback: false,
          })
          .eq('id', course.id);

        // Return updated course
        const { data: updatedCourse } = await supabase
          .from('courses')
          .select()
          .eq('id', course.id)
          .single();

        res.json(forClient(updatedCourse));
        // Readable versions of the new modules, in the background
        void formatCourse(updatedCourse?.id ?? req.params.courseId, req.user!.id).catch((err) => console.error('Formatting failed:', err));
        return;
      } catch (aiError) {
        // Fallback: Create single module with full content
        const fallbackModule = {
          course_id: course.id,
          title: 'Full Content',
          content: content,
          module_order: 1,
          word_count: content.split(/\s+/).length,
          estimated_read_time: Math.ceil(content.split(/\s+/).length / 200),
        };

        await supabase.from('modules').insert(fallbackModule);

        // Update course with fallback status
        await supabase
          .from('courses')
          .update({
            parsing_status: 'completed',
            total_modules: 1,
            used_fallback: true,
            parsing_error: aiError instanceof Error ? aiError.message : 'AI parsing failed',
          })
          .eq('id', course.id);

        const { data: updatedCourse } = await supabase
          .from('courses')
          .select()
          .eq('id', course.id)
          .single();

        res.json(forClient(updatedCourse));
        // Readable versions of the new modules, in the background
        void formatCourse(updatedCourse?.id ?? req.params.courseId, req.user!.id).catch((err) => console.error('Formatting failed:', err));
        return;
      }
    } catch (error) {
      console.error('Generate course error:', error);
      return res.status(500).json({ 
        message: error instanceof Error ? error.message : 'Failed to generate course' 
      });
    }
  }

  /**
   * Get a specific course
   * GET /api/courses/:courseId
   */
  static async getCourse(req: Request, res: Response) {
    try {
      const { courseId } = req.params;
      const userId = req.user?.id;

      const { data: course, error } = await supabase
        .from('courses')
        .select(COURSE_COLUMNS)
        .eq('id', courseId)
        .eq('user_id', userId)
        .single();

      if (error || !course) {
        return res.status(404).json({ message: 'Course not found' });
      }

      return res.json(course);
    } catch (error) {
      return res.status(500).json({ message: 'Failed to fetch course' });
    }
  }

  /**
   * Get all modules for a course
   * GET /api/courses/:courseId/modules
   */
  static async getCourseModules(req: Request, res: Response) {
    try {
      const { courseId } = req.params;
      const userId = req.user?.id;

      // Verify course ownership
      const { data: course } = await supabase
        .from('courses')
        .select('id')
        .eq('id', courseId)
        .eq('user_id', userId)
        .single();

      if (!course) {
        return res.status(404).json({ message: 'Course not found' });
      }

      // ?module=<id> returns just that module (used by live updates)
      const onlyModule = typeof req.query.module === 'string' ? req.query.module : null;
      let query = supabase.from('modules').select().eq('course_id', courseId);
      if (onlyModule) query = query.eq('id', onlyModule);
      const { data: modules, error } = await query.order('module_order', { ascending: true });

      if (error) throw error;

      // Courses created before formatting existed get formatted on first open.
      // Until a module's formatted version is ready, send a tidied version of it.
      const rows = (modules || []) as any[];
      const formattingSupported = rows.length > 0 && 'format_status' in rows[0];
      const pending = formattingSupported && rows.some(needsFormatting);
      if (pending) void formatCourse(courseId, userId!).catch((err) => console.error('Formatting failed:', err));

      return res.json(rows.map((m) => moduleForClient(m, formattingSupported)));
    } catch (error) {
      return res.status(500).json({ message: 'Failed to fetch modules' });
    }
  }

  /** POST /api/courses/:courseId/modules/:moduleId/study */
  static async studyView(req: Request, res: Response) {
    try {
      const { courseId, moduleId } = req.params;
      const { data: course } = await supabase
        .from('courses')
        .select('id, user_context, exam_pattern')
        .eq('id', courseId)
        .eq('user_id', req.user!.id)
        .maybeSingle();
      if (!course) return res.status(404).json({ message: 'Course not found' });
      const { data: module } = await supabase.from('modules').select().eq('id', moduleId).eq('course_id', courseId).maybeSingle();
      if (!module) return res.status(404).json({ message: 'Module not found' });
      return res.json({
        study_content: await studyView(module as any, course.user_context ?? null, (course.exam_pattern as any) ?? null),
      });
    } catch (error) {
      console.error('Study view error:', error);
      return res.status(502).json({ message: 'Could not build the simplified explanation. Please try again.' });
    }
  }

  /**
   * Get all courses for the current user
   * GET /api/courses
   */
  static async getUserCourses(req: Request, res: Response) {
    try {
      const userId = req.user?.id;
      console.log(`🔍 Fetching courses for user: ${userId}`);
      
      if (!userId) {
        console.warn('⚠️ No user ID found in request');
        return res.status(401).json({ message: 'Unauthorized' });
      }

      const { data: courses, error } = await supabase
        .from('courses')
        .select(COURSE_COLUMNS)
        .eq('user_id', userId)
        .order('created_at', { ascending: false });

      if (error) {
        console.error('❌ Supabase error fetching courses:', error);
        throw error;
      }

      console.log(`✅ Found ${courses?.length || 0} courses for user ${userId}`);
      return res.json(courses || []);
    } catch (error) {
      console.error('❌ getUserCourses error:', error);
      return res.status(500).json({ message: 'Failed to fetch courses' });
    }
  }

  /**
   * Delete a course
   * DELETE /api/courses/:courseId
   */
  static async deleteCourse(req: Request, res: Response) {
    try {
      const { courseId } = req.params;
      const userId = req.user?.id;

      const { error } = await supabase
        .from('courses')
        .delete()
        .eq('id', courseId)
        .eq('user_id', userId);

      if (error) throw error;

      return res.json({ message: 'Course deleted successfully' });
    } catch (error) {
      return res.status(500).json({ message: 'Failed to delete course' });
    }
  }

  /**
   * Edit a course's title and/or instructions
   * PATCH /api/courses/:courseId  { title?, user_context? }
   *
   * New instructions apply to the next test at once; rebuilding applies them
   * to the modules (titles, key points).
   */
  static async updateCourse(req: Request, res: Response) {
    try {
      const { courseId } = req.params;
      const userId = req.user!.id;
      const questionChanges = readQuestionChanges(req.body);
      if (typeof questionChanges === 'string') return res.status(400).json({ message: questionChanges });
      const changes: Record<string, string | number | null> = { ...questionChanges };

      if (req.body?.title !== undefined) {
        const title = typeof req.body.title === 'string' ? req.body.title.replace(/\s+/g, ' ').trim() : '';
        if (!title) return res.status(400).json({ message: 'The title cannot be empty.' });
        if (title.length > TITLE_MAX) return res.status(400).json({ message: `Keep the title under ${TITLE_MAX} characters.` });
        changes.title = title;
      }
      if (req.body?.user_context !== undefined) {
        const raw = req.body.user_context;
        if (raw !== null && typeof raw !== 'string') return res.status(400).json({ message: 'Instructions must be text.' });
        const context = (raw ?? '').trim();
        if (context.length > CONTEXT_MAX) {
          return res.status(400).json({ message: `Keep the instructions under ${CONTEXT_MAX} characters.` });
        }
        changes.user_context = context || null;
      }
      if (!Object.keys(changes).length) return res.status(400).json({ message: 'Nothing to change.' });

      const { data: current } = await supabase
        .from('courses')
        .select('user_context')
        .eq('id', courseId)
        .eq('user_id', userId)
        .maybeSingle();
      if (!current) return res.status(404).json({ message: 'Course not found' });
      const contextChanged =
        'user_context' in changes && (changes.user_context ?? null) !== (current.user_context ?? null);

      // Remember which instructions the current modules were built with, the
      // first time they change (courses created after migration 20261209090000)
      if ('user_context' in changes) {
        const { data: built, error: builtError } = await supabase
          .from('courses')
          .select('built_context')
          .eq('id', courseId)
          .maybeSingle();
        if (!builtError && built && built.built_context === null && current.user_context) {
          await supabase.from('courses').update({ built_context: current.user_context }).eq('id', courseId);
        }
      }

      const { data: course, error } = await supabase
        .from('courses')
        .update(changes)
        .eq('id', courseId)
        .eq('user_id', userId)
        .select(COURSE_COLUMNS)
        .single();
      if (error && Object.keys(questionChanges).length && ['42703', 'PGRST204'].includes(error.code)) {
        return res.status(503).json({ message: 'Question settings need database migration 20261221120000.' });
      }
      if (error) throw error;
      // Simplified explanations are written with the old instructions: clear
      // them so the next open rewrites them with the new ones.
      if (contextChanged) {
        const { error: resetError } = await supabase.from('modules').update({ study_content: null }).eq('course_id', courseId);
        if (resetError && !['42703', 'PGRST204'].includes(resetError.code)) {
          console.warn('Could not clear cached study views:', resetError.message);
        }
      }
      return res.json(course);
    } catch (error) {
      console.error('Update course error:', error);
      return res.status(500).json({ message: 'Failed to update the course' });
    }
  }

  /**
   * What the course settings panel shows
   * GET /api/courses/:courseId/settings
   */
  static async getCourseSettings(req: Request, res: Response) {
    try {
      const { courseId } = req.params;
      const userId = req.user!.id;

      const { data: course } = await supabase
        .from('courses')
        .select('id, title, user_context, source_filename, source_file_type, created_at')
        .eq('id', courseId)
        .eq('user_id', userId)
        .maybeSingle();
      if (!course) return res.status(404).json({ message: 'Course not found' });

      // Only the size of the source text, not the text itself
      const [{ data: size }, { data: built, error: builtError }] = await Promise.all([
        supabase.rpc('course_source_size', { p_course_id: courseId }),
        supabase.from('courses').select('module_length, built_context').eq('id', courseId).maybeSingle(),
      ]);

      let rebuild = null;
      let migrationNeeded = !!builtError;
      try {
        rebuild = await rebuildStatus(courseId, userId);
      } catch (err) {
        if (err === MIGRATION_NEEDED) migrationNeeded = true;
        else throw err;
      }

      const builtContext = builtError ? course.user_context : built?.built_context ?? course.user_context;
      const resultsCount = await courseResultCount(courseId).catch(() => null);
      // The course's sources; before migration 20261210090000, its one text
      let sources = await listSources(courseId).catch(() => null);
      if (sources && sources.length === 0) {
        await ensureSources(courseId).catch(() => {});
        sources = await listSources(courseId).catch(() => null);
      }
      const { data: paper } = await supabase.from('courses').select('exam_pattern').eq('id', courseId).maybeSingle();
      const { data: moduleIds } = await supabase.from('modules').select('id').eq('course_id', courseId);
      const questions = await courseQuestionSettings(courseId);
      const defaults = await questionSettings(courseId, userId);
      return res.json({
        /** The course's own question settings (null: not set, or migration missing) */
        questions,
        /** Paper topics that no module covers (null: unknown) */
        paper_gaps: gapsFor(paper?.exam_pattern as any, moduleIds ?? []),
        question_defaults: { type: defaults.type, difficulty: defaults.difficulty, per_module: defaults.perModule },
        title: course.title,
        user_context: course.user_context ?? '',
        module_length: (built?.module_length as ModuleLength) ?? 'standard',
        /** The instructions changed since the modules were built */
        instructions_changed: (course.user_context ?? '') !== (builtContext ?? ''),
        sources: sources ?? [
          {
            id: null,
            filename: course.source_filename,
            file_type: course.source_file_type,
            added_at: course.created_at,
            characters: (size as any)?.characters ?? null,
            words: (size as any)?.words ?? null,
            modules: null,
            results: null,
          },
        ],
        /** Adding and removing sources works (migration applied) */
        sources_enabled: !!sources,
        max_sources: MAX_SOURCES,
        rebuild,
        /** Test results a rebuild would delete */
        results_count: resultsCount,
        migration_needed: migrationNeeded,
      });
    } catch (error) {
      console.error('Course settings error:', error);
      return res.status(500).json({ message: 'Failed to load course settings' });
    }
  }

  /**
   * Rebuild a course's modules with its current instructions
   * POST /api/courses/:courseId/rebuild  { module_length?, discard_scores? }
   *
   * Deletes the course's test results; refused (409) for a course that has
   * results unless discard_scores is true (the student confirmed).
   */
  static async rebuild(req: Request, res: Response) {
    try {
      const { courseId } = req.params;
      const userId = req.user!.id;
      const requested = req.body?.module_length;
      if (requested !== undefined && !isModuleLength(requested)) {
        return res.status(400).json({ message: 'module_length must be short, standard or long.' });
      }
      const moduleLength: ModuleLength = requested ?? (await currentModuleLength(courseId));

      const progressId = progressIdFrom(req.body);
      const outcome = await rebuildCourse(courseId, userId, moduleLength, req.body?.discard_scores === true, (progress) =>
        publishCourseProgress(userId, courseId, progressId, progress)
      );
      const { data: course } = await supabase.from('courses').select(COURSE_COLUMNS).eq('id', courseId).single();
      return res.json({ course, outcome, rebuild: await rebuildStatus(courseId, userId) });
    } catch (error) {
      return sendRebuildError(res, error, 'Failed to rebuild the course');
    }
  }

  /**
   * Add material to a course: its text becomes new modules after the
   * existing ones. Scores are untouched.
   * POST /api/courses/:courseId/sources  { filename, file_type, content, detected_headings?, heading_detection_method? }
   */
  static async addSource(req: Request, res: Response) {
    try {
      const { courseId } = req.params;
      const source = readNewSource(req.body);
      if (typeof source === 'string') return res.status(400).json({ message: source });
      const progressId = progressIdFrom(req.body);
      const outcome = await addSource(courseId, req.user!.id, source, (progress) =>
        publishCourseProgress(req.user!.id, courseId, progressId, progress)
      );
      const { data: course } = await supabase.from('courses').select(COURSE_COLUMNS).eq('id', courseId).single();
      return res.json({ course, outcome });
    } catch (error) {
      return sendRebuildError(res, error, 'Failed to add the material');
    }
  }

  /**
   * Remove a source and the modules built from it
   * DELETE /api/courses/:courseId/sources/:sourceId?discard_scores=true
   *
   * Refused (409) when its modules have test results, unless discard_scores
   * is true (the student confirmed).
   */
  static async removeSource(req: Request, res: Response) {
    try {
      const { courseId, sourceId } = req.params;
      if (!/^[0-9a-f-]{36}$/i.test(sourceId)) return res.status(400).json({ message: 'Invalid source' });
      const outcome = await removeSource(courseId, req.user!.id, sourceId, req.query.discard_scores === 'true');
      const { data: course } = await supabase.from('courses').select(COURSE_COLUMNS).eq('id', courseId).single();
      return res.json({ course, outcome });
    } catch (error) {
      return sendRebuildError(res, error, 'Failed to remove the source');
    }
  }

  /**
   * Split a course saved as a single module ("Split into modules")
   * POST /api/courses/:courseId/retry
   *
   * The same rebuild as above, with the course's module length.
   * POST /api/courses/:courseId/retry  { discard_scores? }
   */
  static async retryGeneration(req: Request, res: Response) {
    try {
      const { courseId } = req.params;
      const userId = req.user!.id;
      const progressId = progressIdFrom(req.body);
      await rebuildCourse(courseId, userId, await currentModuleLength(courseId), req.body?.discard_scores === true, (progress) =>
        publishCourseProgress(userId, courseId, progressId, progress)
      );
      const { data: course } = await supabase.from('courses').select(COURSE_COLUMNS).eq('id', courseId).single();
      return res.json(course);
    } catch (error) {
      return sendRebuildError(res, error, 'Failed to rebuild the course');
    }
  }
}

async function currentModuleLength(courseId: string): Promise<ModuleLength> {
  const { data } = await supabase.from('courses').select('module_length').eq('id', courseId).maybeSingle();
  return isModuleLength(data?.module_length) ? data!.module_length : 'standard';
}
