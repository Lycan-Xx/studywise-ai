import { useState, useEffect } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { Button } from "@/components/ui/button";
import { Brain, User, CheckCircle, ArrowRight, Loader2 } from "lucide-react";
import { Link, useLocation } from "wouter";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/lib/supabase";
import { ApiService } from "@/services/apiService";

/** Read the URL once: did we just come back from Google, and did it report an error? */
function readOAuthReturn() {
  const query = new URLSearchParams(window.location.search);
  const hash = new URLSearchParams(window.location.hash.replace(/^#/, ""));
  const error = query.get("error_description") || hash.get("error_description") || query.get("error") || hash.get("error");
  return {
    isOAuthReturn: query.get("oauth") === "true",
    wantsProfileStep: query.get("step") === "2",
    oauthError: error ? error.replace(/\+/g, " ") : null,
  };
}

export default function AuthRoot() {
  const [{ isOAuthReturn, wantsProfileStep, oauthError }] = useState(readOAuthReturn);
  // Step 0 = "Signing you in…" spinner. Start there when returning from Google so the
  // sign-in card never flashes back while the session and profile are being checked.
  const [currentStep, setCurrentStep] = useState(isOAuthReturn && !oauthError ? 0 : 1);
  const [formData, setFormData] = useState({
    fullName: "",
    learningGoal: ""
  });
  const [isGoogleLoading, setIsGoogleLoading] = useState(false);
  const [isSavingProfile, setIsSavingProfile] = useState(false);
  const [isReturningUser, setIsReturningUser] = useState(false);
  const [errors, setErrors] = useState<{general?: string; learningGoal?: string}>(
    oauthError ? { general: `Google sign-in didn't complete: ${oauthError}` } : {}
  );

  const { user, loading, signInWithGoogle } = useAuth();
  const [, setLocation] = useLocation();

  // Once auth has settled, decide which step to show.
  useEffect(() => {
    if (loading) return; // keep whatever is on screen (spinner for OAuth returns)

    if (!user) {
      setCurrentStep(1);
      return;
    }

    let cancelled = false;
    setCurrentStep(0); // spinner while we look up the profile

    (async () => {
      try {
        const { data: profile, error } = await supabase
          .from('profiles')
          .select('learning_goal, full_name')
          .eq('id', user.id)
          .single();
        if (cancelled) return;

        if (!error && profile?.learning_goal) {
          setIsReturningUser(true);
          setCurrentStep(4); // Welcome back → "Proceed to Dashboard"
          return;
        }
      } catch (err) {
        console.error('Error checking profile:', err);
        if (cancelled) return;
      }

      if (isOAuthReturn && wantsProfileStep) {
        // New (or incomplete) OAuth user: complete the profile
        setFormData(prev => ({ ...prev, fullName: prev.fullName || user.user_metadata?.full_name || "" }));
        setCurrentStep(2);
      } else {
        // Already signed in and just visiting /auth — nothing to do here
        setLocation('/dashboard');
      }
    })();

    return () => { cancelled = true; };
    // Re-run only when the signed-in account changes, not on token refreshes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id, loading]);

  // Coming "Back" from Google restores this page from the back/forward cache with the
  // button still spinning. Reset it so the user can try again.
  useEffect(() => {
    const onPageShow = (e: PageTransitionEvent) => {
      if (e.persisted) setIsGoogleLoading(false);
    };
    window.addEventListener("pageshow", onPageShow);
    return () => window.removeEventListener("pageshow", onPageShow);
  }, []);

  // Animation variants
  const cardVariants = {
    initial: (direction: number) => ({
      x: direction > 0 ? 50 : -50,
      opacity: 0,
      scale: 0.95,
      filter: "blur(8px)"
    }),
    animate: {
      x: 0,
      opacity: 1,
      scale: 1,
      filter: "blur(0px)",
      transition: {
        type: "spring",
        stiffness: 300,
        damping: 25,
        duration: 0.4
      }
    },
    exit: (direction: number) => ({
      x: direction > 0 ? -50 : 50,
      opacity: 0,
      scale: 0.95,
      filter: "blur(8px)",
      transition: {
        type: "spring",
        stiffness: 350,
        damping: 30,
        duration: 0.3
      }
    })
  };

  const backgroundVariants = {
    initial: { opacity: 0 },
    animate: {
      opacity: 1,
      transition: { duration: 0.5, ease: "easeOut" }
    }
  };

  const floatingParticles = {
    animate: {
      y: [0, -15, 0],
      opacity: [0.2, 0.5, 0.2],
      transition: {
        duration: 2,
        repeat: Infinity,
        ease: "easeInOut"
      }
    }
  };

  // Learning goals options
  const learningGoals = [
    { value: "student", label: "I'm a Student" },
    { value: "teacher", label: "I'm a Teacher" },
    { value: "other", label: "Other" }
  ];

  // Background content
  const backgroundContent = {
    // Fallback image
    image: "https://images.unsplash.com/photo-1441974231531-c6227db76b6e?q=80&w=1400&auto=format&fit=crop",
    // Responsive srcSet to load optimal sizes dynamically (saves bandwidth on mobile, stays crisp/unblurred on 4K/retina)
    srcSet: "https://images.unsplash.com/photo-1441974231531-c6227db76b6e?q=80&w=800&auto=format&fit=crop 800w, https://images.unsplash.com/photo-1441974231531-c6227db76b6e?q=80&w=1400&auto=format&fit=crop 1400w, https://images.unsplash.com/photo-1441974231531-c6227db76b6e?q=80&w=2000&auto=format&fit=crop 2000w",
    title: "Transform your\nstudy habits",
    subtitle: "Join thousands of students who've already discovered the power of active learning"
  };

  const handleCompleteProfile = async () => {
    if (!formData.learningGoal) {
      setErrors({ learningGoal: "Please select a learning goal" });
      return;
    }

    setIsSavingProfile(true);
    setErrors({});

    try {
      if (user) {
        const fullName = formData.fullName || user.user_metadata?.full_name;
        const { error } = await supabase
          .from('profiles')
          .upsert({
            id: user.id,
            full_name: fullName,
            learning_goal: formData.learningGoal
          });

        if (error) {
          setErrors({ general: "Failed to update profile. Please try again." });
          return;
        }

        // Settings and the server read the name from user_profiles; keep it in sync.
        if (fullName) {
          ApiService.put('/api/user/profile', { full_name: fullName }).catch((err) =>
            console.warn('Could not sync name to user_profiles:', err)
          );
        }

        setCurrentStep(3); // Show success step
      }
    } catch (error) {
      setErrors({ general: "Failed to complete profile. Please try again." });
    } finally {
      setIsSavingProfile(false);
    }
  };

  const handleGoToDashboard = () => {
    setLocation('/dashboard');
  };

  const handleActualGoogleLogin = async () => {
    setIsGoogleLoading(true);
    setErrors({});

    try {
      const { error } = await signInWithGoogle();
      if (error) {
        setErrors({ general: error.message });
        setIsGoogleLoading(false);
      }
      // On success the browser is about to navigate to Google: keep the spinner
      // showing until it does, instead of flipping back to "Continue with Google".
    } catch (error) {
      setErrors({ general: "Google sign-in failed. Please try again." });
      setIsGoogleLoading(false);
    }
  };

  return (
    <div className="min-h-screen w-full relative flex flex-col lg:flex-row overflow-hidden">
      {/* Background image — use <img> for browser preload scanner priority */}
      <motion.div
        variants={backgroundVariants}
        initial="initial"
        animate="animate"
        className="absolute inset-0 overflow-hidden"
      >
        <img
          src={backgroundContent.image}
          srcSet={backgroundContent.srcSet}
          sizes="100vw"
          alt=""
          aria-hidden="true"
          fetchPriority="high"
          decoding="async"
          className="w-full h-full object-cover object-center"
        />
      </motion.div>

      {/* Floating particles - Fewer on mobile */}
      <div className="absolute inset-0 z-5">
        {Array.from({ length: 4 }).map((_, i) => (
          <motion.div
            key={i}
            variants={floatingParticles}
            animate="animate"
            className="absolute w-1.5 h-1.5 lg:w-2 lg:h-2 bg-white/20 rounded-full blur-sm"
            style={{
              left: `${15 + i * 20}%`,
              top: `${25 + (i % 3) * 25}%`,
              animationDelay: `${i * 0.7}s`
            }}
          />
        ))}
      </div>

      {/* Unified background overlay */}
      <div className="absolute inset-0 bg-gradient-to-br from-black/40 via-black/50 to-black/70 z-10" />

      {/* Dark overlay for readability (removed full-screen blur to keep background crisp and clear in Chrome) */}
      <div className="absolute inset-0 bg-black/30 lg:bg-black/60 z-10" />

      {/* Mobile Header with Background Content - Only on mobile */}
      <div className="flex lg:hidden relative z-20 pt-12 pb-8 px-4">
        <motion.div
          initial={{ opacity: 0, y: -20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5 }}
          className="text-center text-white w-full"
        >
          <motion.h2
            className="text-3xl sm:text-4xl font-light leading-tight mb-2"
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.1, duration: 0.4 }}
          >
            {backgroundContent.title.replace('\n', ' ')}
          </motion.h2>
          <motion.p
            className="text-base sm:text-lg opacity-90 max-w-sm mx-auto px-4"
            initial={{ opacity: 0, y: 15 }}
            animate={{ opacity: 0.9, y: 0 }}
            transition={{ delay: 0.2, duration: 0.4 }}
          >
            {backgroundContent.subtitle}
          </motion.p>
        </motion.div>
      </div>

      {/* Main Authentication Card */}
      <div className="flex-1 flex items-center justify-center p-4 lg:p-8 relative z-20">
        <div className="w-full max-w-md lg:max-w-lg relative z-20">
          {/* Glassmorphism card effect */}
          <motion.div
            initial={{ opacity: 0, y: 30, scale: 0.95 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            transition={{ duration: 0.4, ease: [0.16, 1, 0.3, 1] }}
            className="backdrop-blur-2xl lg:backdrop-blur-3xl bg-gray-900/30 lg:bg-gray-900/20 border border-white/30 lg:border-white/20 rounded-xl lg:rounded-2xl shadow-xl lg:shadow-2xl overflow-hidden"
          >
            <div className="p-6 sm:p-8 lg:p-10 relative">
              {/* Subtle top highlight */}
              <div className="absolute top-0 left-0 right-0 h-px bg-gradient-to-r from-transparent via-white/30 lg:via-white/20 to-transparent" />
              
              {/* Header */}
              <div className="text-center mb-6 lg:mb-8 relative z-10">
                <Link href="/" className="inline-flex items-center justify-center mb-4 lg:mb-6">
                  <Brain className="w-7 h-7 lg:w-8 lg:h-8 text-primary mr-2" />
                  <span className="text-lg lg:text-xl font-semibold text-white">StudyWise AI</span>
                </Link>

                {/* Progress indicator for profile completion */}
                {currentStep === 2 && (
                  <motion.div
                    className="mb-6 lg:mb-8"
                    initial={{ opacity: 0, y: -20 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: 0.2, duration: 0.5 }}
                  >
                    <div className="w-full bg-white/30 lg:bg-white/20 rounded-full h-2 mb-2 backdrop-blur-sm">
                      <motion.div
                        className="bg-gradient-to-r from-white/70 to-white/90 lg:from-white/60 lg:to-white/80 h-2 rounded-full shadow-sm"
                        initial={{ width: 0 }}
                        animate={{ width: "66%" }}
                        transition={{ duration: 0.5, ease: "easeOut" }}
                      />
                    </div>
                    <div className="text-center">
                      <span className="text-xs font-medium text-white/80 lg:text-white/70">
                        Step 2 of 3
                      </span>
                    </div>
                  </motion.div>
                )}

                {/* Animated Content Container */}
                <AnimatePresence mode="wait">
                  <motion.div
                    key={`step-${currentStep}`}
                    custom={1}
                    variants={cardVariants}
                    initial="initial"
                    animate="animate"
                    exit="exit"
                    className="space-y-4 lg:space-y-6 relative z-10"
                  >
                    {/* Step 0 - Signing in / checking profile */}
                    {currentStep === 0 && (
                      <div className="space-y-6 lg:space-y-8 text-center py-4" role="status" aria-live="polite">
                        <div className="mx-auto w-16 h-16 lg:w-20 lg:h-20 bg-white/20 lg:bg-white/10 rounded-full flex items-center justify-center backdrop-blur-sm border border-white/40 lg:border-white/30">
                          <Loader2 className="w-8 h-8 lg:w-10 lg:h-10 text-white animate-spin" aria-hidden="true" />
                        </div>
                        <div>
                          <h1 className="text-2xl lg:text-3xl font-bold text-white mb-2">
                            Signing you in…
                          </h1>
                          <p className="text-base lg:text-lg text-white/80">
                            Setting up your account. This only takes a moment.
                          </p>
                        </div>
                      </div>
                    )}

                    {/* Step 1 - Google Sign In */}
                    {currentStep === 1 && (
                      <div className="space-y-6 lg:space-y-8">
                        <div className="text-center mb-6 lg:mb-8">
                          <h1 className="text-2xl lg:text-3xl font-bold text-white mb-3 lg:mb-4">
                            Welcome to StudyWise AI
                          </h1>
                          <p className="text-base lg:text-lg text-white/90 lg:text-white/80 px-2">
                            Sign in with Google to start your learning journey
                          </p>
                        </div>

                        {errors.general && (
                          <motion.div
                            initial={{ opacity: 0, y: -10 }}
                            animate={{ opacity: 1, y: 0 }}
                            className="mb-4 lg:mb-6 p-3 lg:p-4 bg-red-500/30 lg:bg-red-500/20 border border-red-500/40 lg:border-red-500/30 rounded-lg lg:rounded-xl backdrop-blur-sm"
                          >
                            <p className="text-sm text-white">{errors.general}</p>
                          </motion.div>
                        )}

                        <motion.div
                          initial={{ opacity: 0, y: 20 }}
                          animate={{ opacity: 1, y: 0 }}
                          transition={{ delay: 0.2 }}
                          className="space-y-4 lg:space-y-6"
                        >
                          <Button
                            onClick={handleActualGoogleLogin}
                            disabled={isGoogleLoading}
                            size="lg"
                            className="w-full border-2 px-6 lg:px-8 py-3 lg:py-4 border-white/40 lg:border-white/30 text-white hover:border-white/60 lg:hover:border-white/50 hover:bg-white/15 lg:hover:bg-white/10 rounded-lg lg:rounded-xl font-medium transition-all duration-300 bg-white/25 lg:bg-white/20 backdrop-blur-sm text-base lg:text-lg"
                          >
                            {isGoogleLoading ? (
                              <Loader2 className="w-5 h-5 lg:w-6 lg:h-6 mr-2 lg:mr-3 animate-spin" aria-hidden="true" />
                            ) : (
                              <svg aria-hidden="true" className="w-5 h-5 lg:w-6 lg:h-6 mr-2 lg:mr-3" viewBox="0 0 24 24">
                                <path fill="#4285f4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
                                <path fill="#34a853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                                <path fill="#fbbc05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" />
                                <path fill="#ea4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
                              </svg>
                            )}
                            {isGoogleLoading ? "Redirecting to Google…" : "Continue with Google"}
                          </Button>

                          <div className="text-center">
                            <p className="text-xs lg:text-sm text-white/70 lg:text-white/60 max-w-xs lg:max-w-md mx-auto leading-relaxed px-2">
                              By continuing, you agree to our{" "}
                              <Link href="/terms-of-service" className="text-white hover:underline">
                                Terms of Service
                              </Link>{" "}
                              and{" "}
                              <Link href="/privacy-policy" className="text-white hover:underline">
                                Privacy Policy
                              </Link>
                            </p>
                          </div>
                        </motion.div>
                      </div>
                    )}

                    {/* Step 2 - Complete Profile */}
                    {currentStep === 2 && (
                      <div className="space-y-4 lg:space-y-6">
                        <div className="flex items-start mb-4 lg:mb-6">
                          <div>
                            <h1 className="text-xl lg:text-2xl font-bold text-white mb-2">
                              Complete your profile
                            </h1>
                            <p className="text-white/90 lg:text-white/80 text-sm lg:text-base">
                              Help us personalize your learning experience
                            </p>
                          </div>
                        </div>

                        {errors.general && (
                          <motion.div
                            initial={{ opacity: 0, y: -10 }}
                            animate={{ opacity: 1, y: 0 }}
                            className="mb-4 lg:mb-6 p-3 lg:p-4 bg-red-500/30 lg:bg-red-500/20 border border-red-500/40 lg:border-red-500/30 rounded-lg lg:rounded-xl backdrop-blur-sm"
                          >
                            <p className="text-sm text-white">{errors.general}</p>
                          </motion.div>
                        )}

                        <motion.div
                          initial={{ opacity: 0, y: 20 }}
                          animate={{ opacity: 1, y: 0 }}
                          transition={{ delay: 0.1 }}
                        >
                          <div className="relative">
                            <label className="absolute -top-2 left-3 bg-gray-900/60 lg:bg-gray-900/50 backdrop-blur-sm px-2 text-xs font-medium text-white z-10 rounded">
                              Full Name (Optional)
                            </label>
                            <User className="absolute left-3 top-1/2 transform -translate-y-1/2 w-4 h-4 lg:w-5 lg:h-5 text-white/70 lg:text-white/60" />
                            <input
                              type="text"
                              value={formData.fullName}
                              onChange={(e) => setFormData({ ...formData, fullName: e.target.value })}
                              placeholder={user?.user_metadata?.full_name || "Enter your name"}
                              className="w-full pl-9 lg:pl-10 pr-3 lg:pr-4 py-3 lg:py-4 border border-white/40 lg:border-white/30 bg-white/15 lg:bg-white/10 backdrop-blur-sm rounded-lg lg:rounded-xl focus:ring-2 focus:ring-white/60 lg:focus:ring-white/50 focus:border-white/60 lg:focus:border-white/50 outline-none text-sm lg:text-base text-white placeholder-white/60 lg:placeholder-white/50 transition-all duration-300"
                            />
                          </div>
                        </motion.div>

                        <motion.div
                          initial={{ opacity: 0, y: 20 }}
                          animate={{ opacity: 1, y: 0 }}
                          transition={{ delay: 0.2 }}
                        >
                          <div className="space-y-2 lg:space-y-3">
                            <label className="block text-sm font-medium text-white mb-2 lg:mb-3">
                              What's your learning goal?
                            </label>
                            {learningGoals.map((goal, index) => (
                              <motion.label
                                key={goal.value}
                                initial={{ opacity: 0, x: -20 }}
                                animate={{ opacity: 1, x: 0 }}
                                transition={{ delay: 0.3 + index * 0.1 }}
                                className={`flex items-center p-3 lg:p-4 border rounded-lg lg:rounded-xl cursor-pointer transition-all duration-300 backdrop-blur-sm ${
                                  formData.learningGoal === goal.value
                                    ? 'border-white/70 lg:border-white/60 bg-white/25 lg:bg-white/20 scale-[1.01] lg:scale-[1.02]'
                                    : 'border-white/40 lg:border-white/30 bg-white/15 lg:bg-white/10 hover:bg-white/20 lg:hover:bg-white/15 hover:scale-[1.01]'
                                }`}
                                whileHover={{ scale: 1.01 }}
                                whileTap={{ scale: 0.99 }}
                              >
                                <input
                                  type="radio"
                                  name="learningGoal"
                                  value={goal.value}
                                  checked={formData.learningGoal === goal.value}
                                  onChange={(e) => setFormData({ ...formData, learningGoal: e.target.value })}
                                  className="sr-only"
                                />
                                <motion.div
                                  className={`w-4 h-4 lg:w-5 lg:h-5 rounded-full border-2 mr-2 lg:mr-3 flex items-center justify-center ${
                                    formData.learningGoal === goal.value 
                                      ? 'border-white bg-white' 
                                      : 'border-white/60 lg:border-white/50'
                                  }`}
                                  animate={{
                                    borderColor: formData.learningGoal === goal.value ? '#ffffff' : 'rgba(255,255,255,0.6)',
                                    backgroundColor: formData.learningGoal === goal.value ? '#ffffff' : 'transparent'
                                  }}
                                  transition={{ duration: 0.2 }}
                                >
                                  {formData.learningGoal === goal.value && (
                                    <motion.div
                                      className="w-1.5 h-1.5 lg:w-2 lg:h-2 bg-black rounded-full"
                                      initial={{ scale: 0 }}
                                      animate={{ scale: 1 }}
                                      transition={{ duration: 0.2 }}
                                    />
                                  )}
                                </motion.div>
                                <span className="text-white font-medium text-sm lg:text-base">{goal.label}</span>
                              </motion.label>
                            ))}
                          </div>
                          {errors.learningGoal && (
                            <motion.p
                              initial={{ opacity: 0, y: -10 }}
                              animate={{ opacity: 1, y: 0 }}
                              className="mt-2 text-sm text-red-400"
                            >
                              {errors.learningGoal}
                            </motion.p>
                          )}
                        </motion.div>

                        <motion.div
                          initial={{ opacity: 0, y: 20 }}
                          animate={{ opacity: 1, y: 0 }}
                          transition={{ delay: 0.7 }}
                        >
                          <Button
                            onClick={handleCompleteProfile}
                            disabled={!formData.learningGoal || isSavingProfile}
                            size="lg"
                            className="w-full px-6 lg:px-8 py-3 lg:py-4 bg-white/95 lg:bg-white/90 hover:bg-white text-black rounded-lg lg:rounded-xl font-medium transition-all duration-300 backdrop-blur-sm text-sm lg:text-base"
                          >
                            {isSavingProfile ? (<><Loader2 className="w-4 h-4 mr-2 animate-spin" aria-hidden="true" />Saving…</>) : "Complete Profile & Start Learning"}
                          </Button>
                        </motion.div>
                      </div>
                    )}

                    {/* Step 3 - Success (New User) */}
                    {currentStep === 3 && (
                      <motion.div
                        className="space-y-6 lg:space-y-8 text-center"
                        initial={{ opacity: 0, scale: 0.9 }}
                        animate={{ opacity: 1, scale: 1 }}
                        transition={{ duration: 0.5 }}
                      >
                        <motion.div
                          className="w-16 h-16 lg:w-20 lg:h-20 bg-white/25 lg:bg-white/20 backdrop-blur-sm rounded-full flex items-center justify-center mx-auto mb-4 lg:mb-6 border border-white/40 lg:border-white/30"
                          initial={{ scale: 0, rotate: -180 }}
                          animate={{ scale: 1, rotate: 0 }}
                          transition={{ delay: 0.2, duration: 0.6, type: "spring", stiffness: 200 }}
                        >
                          <CheckCircle className="w-8 h-8 lg:w-10 lg:h-10 text-green-400" />
                        </motion.div>

                        <motion.div
                          initial={{ opacity: 0, y: 20 }}
                          animate={{ opacity: 1, y: 0 }}
                          transition={{ delay: 0.4 }}
                        >
                          <h1 className="text-xl lg:text-2xl font-bold text-white mb-3 lg:mb-4">
                            Welcome to StudyWise AI!
                          </h1>
                          <p className="text-white/90 lg:text-white/80 mb-6 lg:mb-8 text-sm lg:text-base">
                            Your profile is complete. Ready to start your learning journey?
                          </p>
                          
                          <Button
                            onClick={handleGoToDashboard}
                            size="lg"
                            className="bg-white/95 lg:bg-white/90 hover:bg-white text-black px-6 lg:px-8 py-3 rounded-lg lg:rounded-xl font-medium transition-all duration-300 backdrop-blur-sm inline-flex items-center text-sm lg:text-base"
                          >
                            Proceed to Dashboard
                            <ArrowRight className="w-4 h-4 lg:w-5 lg:h-5 ml-2" />
                          </Button>
                        </motion.div>
                      </motion.div>
                    )}

                    {/* Step 4 - Welcome Back (Returning User) */}
                    {currentStep === 4 && isReturningUser && (
                      <motion.div
                        className="space-y-6 lg:space-y-8 text-center"
                        initial={{ opacity: 0, scale: 0.9 }}
                        animate={{ opacity: 1, scale: 1 }}
                        transition={{ duration: 0.5 }}
                      >
                        <motion.div
                          className="w-16 h-16 lg:w-20 lg:h-20 bg-white/25 lg:bg-white/20 backdrop-blur-sm rounded-full flex items-center justify-center mx-auto mb-4 lg:mb-6 border border-white/40 lg:border-white/30"
                          initial={{ scale: 0 }}
                          animate={{ scale: 1 }}
                          transition={{ delay: 0.2, type: "spring", stiffness: 300 }}
                        >
                          <Brain className="w-8 h-8 lg:w-10 lg:h-10 text-white" />
                        </motion.div>
                        
                        <motion.div
                          initial={{ opacity: 0, y: 20 }}
                          animate={{ opacity: 1, y: 0 }}
                          transition={{ delay: 0.4 }}
                        >
                          <h1 className="text-xl lg:text-2xl font-bold text-white mb-2">
                            Welcome back{user?.user_metadata?.full_name ? `, ${user.user_metadata.full_name.split(' ')[0]}` : ''}!
                          </h1>
                          <p className="text-white/90 lg:text-white/80 mb-6 lg:mb-8 text-sm lg:text-base">
                            Great to see you again. Ready to continue learning?
                          </p>

                          <Button
                            onClick={handleGoToDashboard}
                            size="lg"
                            className="bg-white/95 lg:bg-white/90 hover:bg-white text-black px-6 lg:px-8 py-3 rounded-lg lg:rounded-xl font-medium transition-all duration-300 backdrop-blur-sm inline-flex items-center text-sm lg:text-base"
                          >
                            Proceed to Dashboard
                            <ArrowRight className="w-4 h-4 lg:w-5 lg:h-5 ml-2" />
                          </Button>
                        </motion.div>
                      </motion.div>
                    )}
                  </motion.div>
                </AnimatePresence>
              </div>
            </div>
          </motion.div>
        </div>
      </div>

      {/* Right side - Desktop Background text */}
      <div className="hidden lg:flex flex-1 items-center justify-center relative z-20">
        <motion.div
          initial={{ opacity: 0, x: 50 }}
          animate={{ opacity: 1, x: 0 }}
          transition={{ duration: 0.5, ease: "easeOut" }}
          className="text-center text-white px-8"
        >
          <motion.h2
            className="text-4xl xl:text-5xl 2xl:text-6xl font-light leading-tight mb-4"
            initial={{ opacity: 0, y: 30 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.2, duration: 0.5 }}
          >
            {backgroundContent.title.split('\n').map((line, i) => (
              <span key={i}>
                {line}
                {i < backgroundContent.title.split('\n').length - 1 && <br />}
              </span>
            ))}
          </motion.h2>
          <motion.p
            className="text-lg xl:text-xl opacity-90 max-w-md"
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 0.9, y: 0 }}
            transition={{ delay: 0.4, duration: 0.5 }}
          >
            {backgroundContent.subtitle}
          </motion.p>
        </motion.div>
      </div>

      {/* Unsplash Attribution */}
      <div className="absolute bottom-1 right-2 z-30">
        <a
          href="https://images.unsplash.com/photo-1441974231531-c6227db76b6e?q=80&w=2560&auto=format&fit=crop"
          target="_blank"
          rel="noopener noreferrer"
          className="text-white/30 text-xs hover:text-white/50 transition-colors duration-200"
        >
          unsplash image
        </a>
      </div>
    </div>
  );
}
