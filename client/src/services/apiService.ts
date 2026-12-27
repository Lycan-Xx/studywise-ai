import { supabase } from '@/lib/supabase';

// Reference the variable directly: touching the whole import.meta.env object
// makes Vite inline EVERY VITE_* variable into the public bundle.
const API_BASE_URL = import.meta.env.VITE_API_URL || '';

export class ApiService {
  /** Throw an Error carrying the server's `message` field when present. */
  private static async throwResponseError(response: Response, fallback: string): Promise<never> {
    let message = fallback;
    try {
      const body = await response.json();
      if (body && typeof body.message === 'string' && body.message) message = body.message;
    } catch {
      // Non-JSON body — keep the fallback message
    }
    throw new Error(message);
  }

  private static getFullUrl(endpoint: string): string {
    // If endpoint starts with http, it's already a full URL
    if (endpoint.startsWith('http')) {
      return endpoint;
    }

    // If we have a base URL, use it
    if (API_BASE_URL) {
      return `${API_BASE_URL}${endpoint}`;
    }

    // Fallback to relative URL (for development)
    return endpoint;
  }

  /** Keep the API server awake (Render's free plan sleeps after 15 idle minutes). Never throws. */
  static ping(): void {
    fetch(this.getFullUrl('/health'), { cache: 'no-store' }).catch(() => {});
  }

  private static async getAuthHeaders(): Promise<Record<string, string>> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };

    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (session?.access_token) {
        headers['Authorization'] = `Bearer ${session.access_token}`;
      }
    } catch (error) {
      console.warn('Failed to get session for auth headers:', error);
    }

    return headers;
  }

  static async post(endpoint: string, data?: any, opts?: { signal?: AbortSignal }): Promise<Response> {
    const url = this.getFullUrl(endpoint);
    const headers = await this.getAuthHeaders();

    return fetch(url, {
      method: 'POST',
      headers,
      body: data ? JSON.stringify(data) : undefined,
      signal: opts?.signal,
    });
  }

  static async get(endpoint: string): Promise<Response> {
    const url = this.getFullUrl(endpoint);
    const headers = await this.getAuthHeaders();

    return fetch(url, {
      method: 'GET',
      headers,
    });
  }

  static async put(endpoint: string, data?: any, opts?: { signal?: AbortSignal }): Promise<Response> {
    const url = this.getFullUrl(endpoint);
    const headers = await this.getAuthHeaders();

    return fetch(url, {
      method: 'PUT',
      headers,
      body: data ? JSON.stringify(data) : undefined,
      signal: opts?.signal,
    });
  }

  static async patch(endpoint: string, data?: any): Promise<Response> {
    const url = this.getFullUrl(endpoint);
    const headers = await this.getAuthHeaders();

    return fetch(url, {
      method: 'PATCH',
      headers,
      body: data ? JSON.stringify(data) : undefined,
    });
  }

  static async delete(endpoint: string): Promise<Response> {
    const url = this.getFullUrl(endpoint);
    const headers = await this.getAuthHeaders();

    return fetch(url, {
      method: 'DELETE',
      headers,
    });
  }

  // ==================== COURSE ENDPOINTS ====================

  /**
   * Generate a new course from uploaded content
   */
  static async generateCourse(data: {
    filename: string;
    content: string;
    userContext?: string;
    fileType: 'pdf' | 'docx' | 'txt' | 'md' | 'image';
    detectedHeadings?: Array<{ text: string; level: number; position: number }>;
    headingDetectionMethod?: 'html' | 'markdown' | 'heuristic' | 'none';
    /** 'past_paper' builds AI study notes from the paper's topics and saves its exam pattern */
    sourceKind?: 'notes' | 'past_paper';
    /** Lets the server send live progress messages for this request */
    progressId?: string;
  }): Promise<any> {
    const payload = {
      filename: data.filename,
      file_type: data.fileType,
      content: data.content,
      user_context: data.userContext,
      // Structural hints — server uses these to anchor module boundaries
      detected_headings: data.detectedHeadings || [],
      heading_detection_method: data.headingDetectionMethod || 'none',
      source_kind: data.sourceKind || 'notes',
      progress_id: data.progressId,
    };
    const response = await this.post('/api/courses/generate', payload);
    if (!response.ok) await this.throwResponseError(response, 'Failed to generate course');
    return response.json();
  }

  /**
   * Fetch a specific course with all its modules
   */
  static async fetchCourse(courseId: string): Promise<any> {
    const response = await this.get(`/api/courses/${courseId}`);
    if (!response.ok) throw new Error('Failed to fetch course');
    return response.json();
  }

  /**
   * Get all courses for the current user
   */
  static async getUserCourses(): Promise<any[]> {
    const response = await this.get('/api/courses');
    if (!response.ok) throw new Error('Failed to fetch user courses');
    return response.json();
  }

  /**
   * Delete a course and all associated data
   */
  static async deleteCourse(courseId: string): Promise<void> {
    const response = await this.delete(`/api/courses/${courseId}`);
    if (!response.ok) throw new Error('Failed to delete course');
  }

  /**
   * Retry/Regenerate a failed course
   */
  /** Rebuild a course's modules; `discardScores` confirms its test results may be deleted */
  static async retryCourseGeneration(courseId: string, discardScores = false, progressId?: string): Promise<any> {
    const response = await this.post(`/api/courses/${courseId}/retry`, { discard_scores: discardScores, progress_id: progressId });
    if (!response.ok) await this.throwResponseError(response, 'Failed to rebuild the course');
    return response.json();
  }

  /** Change a course's title and/or instructions; returns the course */
  static async updateCourse(courseId: string, changes: {
    title?: string;
    user_context?: string | null;
    question_type?: string;
    difficulty?: string;
    questions_per_module?: number;
    exam_question_count?: number | null;
  }): Promise<any> {
    const response = await this.patch(`/api/courses/${courseId}`, changes);
    if (!response.ok) await this.throwResponseError(response, 'Could not save the changes');
    return response.json();
  }

  static async getStudyView(courseId: string, moduleId: string): Promise<string> {
    const response = await this.post(`/api/courses/${courseId}/modules/${moduleId}/study`, {});
    if (!response.ok) await this.throwResponseError(response, 'Could not build the simplified explanation');
    return (await response.json()).study_content;
  }

  /** What the course settings panel shows */
  static async getCourseSettings(courseId: string): Promise<any> {
    const response = await this.get(`/api/courses/${courseId}/settings`);
    if (!response.ok) await this.throwResponseError(response, 'Could not load the course settings');
    return response.json();
  }

  /** Rebuild a course's modules with its current instructions. Deletes its test results (the student confirmed). */
  static async rebuildCourse(courseId: string, moduleLength: 'short' | 'standard' | 'long', progressId?: string): Promise<any> {
    const response = await this.post(`/api/courses/${courseId}/rebuild`, {
      module_length: moduleLength,
      discard_scores: true,
      progress_id: progressId,
    });
    if (!response.ok) await this.throwResponseError(response, 'Could not rebuild the course');
    return response.json();
  }

  /** Add material to a course as new modules after the existing ones */
  static async addCourseSource(
    courseId: string,
    data: {
      filename: string;
      fileType: 'pdf' | 'docx' | 'txt' | 'md' | 'image';
      content: string;
      detectedHeadings?: Array<{ text: string; level: number; position: number }>;
      headingDetectionMethod?: 'html' | 'markdown' | 'heuristic' | 'none';
      sourceKind?: 'notes' | 'past_paper';
      /** Lets the server send live progress messages for this request */
      progressId?: string;
    }
  ): Promise<any> {
    const response = await this.post(`/api/courses/${courseId}/sources`, {
      filename: data.filename,
      file_type: data.fileType,
      content: data.content,
      detected_headings: data.detectedHeadings || [],
      heading_detection_method: data.headingDetectionMethod || 'none',
      source_kind: data.sourceKind || 'notes',
      progress_id: data.progressId,
    });
    if (!response.ok) await this.throwResponseError(response, 'Could not add the material');
    return response.json();
  }

  /** Remove a source and its modules. Deletes their module test results (the student confirmed). */
  static async removeCourseSource(courseId: string, sourceId: string): Promise<any> {
    const response = await this.delete(`/api/courses/${courseId}/sources/${sourceId}?discard_scores=true`);
    if (!response.ok) await this.throwResponseError(response, 'Could not remove the source');
    return response.json();
  }

  // ==================== MODULE TEST ENDPOINTS ====================

  /**
   * Generate a test for a specific module
   */
  static async generateModuleTest(data: {
    courseId: string;
    moduleId: string;
    numberOfQuestions?: number;
    questionType?: 'mcq' | 'true_false' | 'mixed';
    difficulty?: 'easy' | 'medium' | 'hard';
  }): Promise<any> {
    const { courseId, moduleId } = data;
    const response = await this.post(
      `/api/courses/${courseId}/modules/${moduleId}/test/generate`,
      data
    );
    if (!response.ok) await this.throwResponseError(response, 'Failed to generate module test');
    return response.json();
  }

  /**
   * Generate an exam for the entire course
   */
  static async generateCourseExam(courseId: string): Promise<any> {
    const response = await this.post(`/api/courses/${courseId}/exam/generate`, {});
    if (!response.ok) await this.throwResponseError(response, 'Failed to generate course exam');
    return response.json();
  }

  /**
   * Fetch a specific test
   */
  static async fetchTest(testId: string): Promise<any> {
    const response = await this.get(`/api/tests/${testId}`);
    if (!response.ok) throw new Error('Failed to fetch test');
    return response.json();
  }

  /**
   * Get all tests for a module
   */
  static async getModuleTests(courseId: string, moduleId: string): Promise<any[]> {
    const response = await this.get(
      `/api/courses/${courseId}/modules/${moduleId}/tests`
    );
    if (!response.ok) throw new Error('Failed to fetch module tests');
    return response.json();
  }

  /**
   * Delete a test
   */
  static async deleteTest(testId: string): Promise<void> {
    const response = await this.delete(`/api/tests/${testId}`);
    if (!response.ok) throw new Error('Failed to delete test');
  }

  // ==================== TEST SUBMISSION & RESULTS ====================

  /**
   * Submit a completed test
   */
  static async submitTest(data: {
    testId: string;
    answers: Record<string, string>;
    timeSpent: number;
    /** Seconds per question, by question id */
    questionTimes?: Record<string, number>;
    /** Ids of questions flagged as unsure */
    flagged?: string[];
  }): Promise<any> {
    const response = await this.post(`/api/tests/${data.testId}/submit`, {
      answers: data.answers,
      timeSpent: data.timeSpent,
      questionTimes: data.questionTimes,
      flagged: data.flagged,
    });
    if (!response.ok) throw new Error('Failed to submit test');
    return response.json();
  }

  /**
   * Fetch test result
   */
  static async fetchTestResult(resultId: string): Promise<any> {
    const response = await this.get(`/api/results/${resultId}`);
    if (!response.ok) throw new Error('Failed to fetch test result');
    return response.json();
  }

  /**
   * Get all results for a module
   */
  static async getModuleResults(courseId: string, moduleId: string): Promise<any[]> {
    const response = await this.get(
      `/api/courses/${courseId}/modules/${moduleId}/results`
    );
    if (!response.ok) throw new Error('Failed to fetch module results');
    return response.json();
  }

  /**
   * Get aggregated statistics for a course
   */
  static async getCourseStatistics(courseId: string): Promise<any> {
    const response = await this.get(`/api/courses/${courseId}/statistics`);
    if (!response.ok) throw new Error('Failed to fetch course statistics');
    return response.json();
  }

  /**
   * Request AI analysis for a test result
   */
  static async requestAIAnalysis(testId: string): Promise<any> {
    const response = await this.post(`/api/tests/${testId}/insights/request`, {});
    if (!response.ok) throw new Error('Failed to request AI analysis');
    return response.json();
  }

  /**
   * Get all course-level performance results
   */
  static async getCoursePerformance(): Promise<any[]> {
    const response = await this.get('/api/results/courses');
    if (!response.ok) throw new Error('Failed to fetch course performance');
    return response.json();
  }

  /** The signed-in user's own AI usage and its cost */
  static async getMyUsage(): Promise<any> {
    const response = await this.get('/api/user/usage');
    if (!response.ok) await this.throwResponseError(response, 'Could not load your usage');
    return response.json();
  }

  /**
   * Get all module-level performance results for a course
   */
  static async getModulePerformance(courseId: string): Promise<any[]> {
    const response = await this.get(`/api/results/courses/${courseId}/modules`);
    if (!response.ok) throw new Error('Failed to fetch module performance');
    return response.json();
  }

  /**
   * Get specific test result
   */
  static async getTestResult(testId: string): Promise<any> {
    const response = await this.get(`/api/tests/${testId}/result`);
    if (!response.ok) throw new Error('Failed to fetch test result');
    return response.json();
  }

  /**
   * Get questions for a test
   */
  static async getTestQuestions(testId: string): Promise<any[]> {
    const response = await this.get(`/api/tests/${testId}/questions`);
    if (!response.ok) return [];
    return response.json();
  }

  /**
   * Get user answers for a test
   */
  static async getTestAnswers(testId: string): Promise<any[]> {
    const response = await this.get(`/api/tests/${testId}/answers`);
    if (!response.ok) return [];
    return response.json();
  }

  /**
   * Get combined stats for a test (module + course averages)
   */
  static async getTestStats(testId: string): Promise<any> {
    const response = await this.get(`/api/tests/${testId}/stats`);
    if (!response.ok) throw new Error('Failed to fetch test stats');
    return response.json();
  }

  // ==================== USER PREFERENCES ====================

  /**
   * Update user test preferences
   */
  static async updateUserPreferences(data: {
    questionDifficulty?: 'easy' | 'medium' | 'hard';
    questionTypes?: ('mcq' | 'true_false')[];
    defaultQuestionsPerModule?: number;
  }): Promise<any> {
    const response = await this.put('/api/user/preferences', data);
    if (!response.ok) throw new Error('Failed to update preferences');
    return response.json();
  }

  /**
   * Get user test preferences
   */
  static async getUserPreferences(): Promise<any> {
    const response = await this.get('/api/user/preferences');
    if (!response.ok) throw new Error('Failed to fetch preferences');
    return response.json();
  }
}

export default ApiService;
