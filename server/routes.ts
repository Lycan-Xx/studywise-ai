import { Router } from 'express';
import { CourseController } from './controllers/CourseController.js';
import { ModuleTestController } from './controllers/ModuleTestController.js';
import { ResultsController } from './controllers/ResultsController.js';
import { IngestController } from './controllers/IngestController.js';
import { UsageController } from './controllers/UsageController.js';
import { createHash } from 'node:crypto';
import { supabase } from './lib/supabase.js';
import { runWithUsage, featureForRoute } from './lib/usage.js';

const router = Router();

type AuthUser = { id: string; email: string; user_metadata?: Record<string, any> };

// Validated tokens, so most requests skip the round trip to Supabase Auth
// (~0.3 s from Render). An entry lives 5 minutes at most and never past the
// token's own expiry; a signed-out session keeps working for at most that long.
const TOKEN_CACHE_MS = 5 * 60 * 1000;
const tokenCache = new Map<string, { user: AuthUser; until: number }>();

function tokenExpiry(token: string): number {
  try {
    const exp = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).exp;
    return typeof exp === 'number' ? exp * 1000 : 0;
  } catch {
    return 0;
  }
}

async function userForToken(token: string): Promise<AuthUser | null> {
  const key = createHash('sha256').update(token).digest('base64url');
  const now = Date.now();
  const hit = tokenCache.get(key);
  if (hit && hit.until > now) return hit.user;

  const { data: { user }, error } = await supabase.auth.getUser(token);
  if (error || !user) {
    tokenCache.delete(key);
    return null;
  }
  const until = Math.min(now + TOKEN_CACHE_MS, tokenExpiry(token) || now);
  if (until > now) {
    if (tokenCache.size > 5000) tokenCache.clear();
    tokenCache.set(key, { user: user as AuthUser, until });
  }
  return user as AuthUser;
}

// Validate the Supabase JWT from the Authorization header, then run the rest of
// the request inside a usage context so AI calls are logged against this user.
const authMiddleware = async (req: any & { user?: AuthUser }, res: any, next: any) => {
  const authHeader = req.headers['authorization'] as string;
  if (!authHeader?.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Missing or invalid Authorization header' });
  }

  let user: AuthUser | null;
  try {
    user = await userForToken(authHeader.slice(7));
  } catch (err) {
    return res.status(401).json({ error: 'Token validation failed' });
  }
  if (!user) {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
  req.user = user;
  runWithUsage(
    {
      userId: user.id,
      feature: featureForRoute(req.method, req.path),
      courseId: req.params?.courseId,
      testId: req.params?.testId,
    },
    next
  );
};

// ============================================================================
// NEW COURSE-CENTRIC ROUTES
// ============================================================================

// Course routes
router.post('/courses/generate', authMiddleware, CourseController.generateCourse);
router.get('/courses', authMiddleware, CourseController.getUserCourses);
router.get('/courses/:courseId', authMiddleware, CourseController.getCourse);
router.get('/courses/:courseId/modules', authMiddleware, CourseController.getCourseModules);
router.post('/courses/:courseId/modules/:moduleId/study', authMiddleware, CourseController.studyView);
router.delete('/courses/:courseId', authMiddleware, CourseController.deleteCourse);
router.post('/courses/:courseId/retry', authMiddleware, CourseController.retryGeneration);
router.patch('/courses/:courseId', authMiddleware, CourseController.updateCourse);
router.get('/courses/:courseId/settings', authMiddleware, CourseController.getCourseSettings);
router.post('/courses/:courseId/rebuild', authMiddleware, CourseController.rebuild);
router.post('/courses/:courseId/sources', authMiddleware, CourseController.addSource);
router.delete('/courses/:courseId/sources/:sourceId', authMiddleware, CourseController.removeSource);

// Module test routes
router.post('/courses/:courseId/modules/:moduleId/test/generate', authMiddleware, ModuleTestController.generateModuleTest);
router.post('/courses/:courseId/exam/generate', authMiddleware, ModuleTestController.generateCourseExam);
router.post('/tests/:testId/submit', authMiddleware, ModuleTestController.submitTest);
router.post('/tests/:testId/insights/request', authMiddleware, ModuleTestController.requestInsights);

// Results routes
router.get('/results/courses', authMiddleware, ResultsController.getCourseResults);
router.get('/results/courses/:courseId/modules', authMiddleware, ResultsController.getModuleResults);
router.get('/tests/:testId/result', authMiddleware, ResultsController.getTestResult);
router.get('/tests/:testId/questions', authMiddleware, ResultsController.getTestQuestions);
router.get('/tests/:testId/answers', authMiddleware, ResultsController.getTestAnswers);
router.get('/tests/:testId/stats', authMiddleware, ResultsController.getTestStats);

// Scanned / handwritten documents, read page by page (docs/ocr-plan.md)
router.post('/ingest/jobs', authMiddleware, IngestController.createJob);
router.get('/ingest/jobs/:jobId', authMiddleware, IngestController.getJob);
router.put('/ingest/jobs/:jobId/pages/:page', authMiddleware, IngestController.putPage);
router.post('/ingest/jobs/:jobId/complete', authMiddleware, IngestController.complete);

// User profile routes
router.get('/user/usage', authMiddleware, UsageController.getMyUsage);
router.get('/user/profile', authMiddleware, async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('user_profiles')
      .select('*')
      .eq('id', req.user!.id)
      .single();
    
    if (error) {
      // PGRST116 means no rows found for .single()
      if (error.code === 'PGRST116') {
        return res.json({
          id: req.user!.id,
          email: (req as any).user!.email,
          full_name: (req as any).user!.user_metadata?.full_name || '',
          default_question_type: 'mixed',
          default_difficulty: 'medium',
          default_questions_per_module: 10,
          theme: 'system'
        });
      }
      throw error;
    }
    res.json(data);
  } catch (error) {
    console.error('Fetch profile error:', error);
    res.status(500).json({ message: 'Failed to fetch profile' });
  }
});

router.put('/user/profile', authMiddleware, async (req, res) => {
  try {
    const userId = req.user!.id;

    // Only these columns may be changed by the user (never id, email, timestamps…)
    const EDITABLE = [
      'full_name', 'avatar_url', 'learning_goal', 'theme',
      'default_question_type', 'default_difficulty', 'default_questions_per_module',
    ] as const;
    const updates: Record<string, unknown> = {};
    for (const key of EDITABLE) {
      if (req.body?.[key] !== undefined) updates[key] = req.body[key];
    }
    if (updates.learning_goal !== undefined && !['student', 'teacher', 'other'].includes(String(updates.learning_goal))) {
      return res.status(400).json({ message: 'Invalid learning goal' });
    }

    const { data, error } = await supabase
      .from('user_profiles')
      .upsert({
        ...updates,
        id: userId,
        email: req.user!.email,
        updated_at: new Date().toISOString()
      })
      .select()
      .single();
    
    if (error) {
      console.error('❌ Profile update failed:', error);
      throw error;
    }
    
    console.log('✅ Profile updated successfully');
    res.json(data);
  } catch (error) {
    res.status(500).json({ message: 'Failed to update profile' });
  }
});

// ============================================================================
// LEGACY ROUTES (Keep for backward compatibility)
// ============================================================================
// Legacy routes have been removed in Phase 2 as the project has transitioned
// fully to the course-centric architecture.

export default router;
