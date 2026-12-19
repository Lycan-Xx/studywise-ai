import { useState, useEffect } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useAuth } from "@/contexts/AuthContext";
import { useToast } from "@/hooks/use-toast";
import { useLocation } from "wouter";
import { Bell, LogOut, User, Settings as SettingsIcon, Save, AlertTriangle, RefreshCw } from "lucide-react";
import { ApiService } from "@/services/apiService";
import { UsageCard } from "@/components/settings/UsageCard";
import { InstallAppCard } from "@/components/pwa/InstallApp";
import { PageHeader } from '@/components/layout/PageHeader';

export default function Settings() {
  const { user, signOut, updatePassword } = useAuth();
  const { toast } = useToast();
  const [, setLocation] = useLocation();
  
  const [profileInfo, setProfileInfo] = useState({
    username: "",
    email: "",
    fullName: "",
    avatarUrl: "",
  });

  const [aiPreferences, setAiPreferences] = useState({
    default_question_type: 'mixed' as 'mcq' | 'true_false' | 'mixed',
    default_difficulty: 'medium' as 'easy' | 'medium' | 'hard',
    default_questions_per_module: 10,
  });
  const [isSavingAi, setIsSavingAi] = useState(false);

  // Load user data when component mounts or user changes
  useEffect(() => {
    if (user) {
      // For Google OAuth, the avatar URL is typically in identities[0].identity_data.picture
      const googleIdentity = user.identities?.find((identity: any) => identity.provider === 'google');
      const googleAvatarUrl = googleIdentity?.identity_data?.picture;

      setProfileInfo({
        username: user.email?.split('@')[0] || '',
        email: user.email || '',
        fullName: user.user_metadata?.full_name || user.user_metadata?.name || '',
        avatarUrl: user.user_metadata?.avatar_url || user.user_metadata?.picture || user.user_metadata?.photoURL || googleAvatarUrl || '',
      });

      loadAiPreferences();
    }
  }, [user]);

  const loadAiPreferences = async () => {
    try {
      const data = await ApiService.get('/api/user/profile').then(res => res.json());
      if (data) {
        setAiPreferences({
          default_question_type: data.default_question_type || 'mixed',
          default_difficulty: data.default_difficulty || 'medium',
          default_questions_per_module: data.default_questions_per_module || 10,
        });
      }
    } catch (error) {
      console.error('Failed to load AI preferences:', error);
    }
  };

  const handleSaveAiPreferences = async () => {
    setIsSavingAi(true);
    try {
      await ApiService.put('/api/user/profile', aiPreferences);
      toast({
        title: "Settings saved",
        description: "Your question generation preferences have been updated.",
      });
    } catch (error) {
      toast({
        title: "Error",
        description: "Failed to save settings. Please try again.",
        variant: "destructive",
      });
    } finally {
      setIsSavingAi(false);
    }
  };

  const [accountSettings, setAccountSettings] = useState({
    emailNotifications: true,
    pushNotifications: false,
    weeklyDigest: true,
  });

  const [privacySettings, setPrivacySettings] = useState({
    dataCollection: true,
    analyticsTracking: false,
  });

  const [showDeleteDialog, setShowDeleteDialog] = useState(false);
  const [showPasswordDialog, setShowPasswordDialog] = useState(false);
  const [showSignOutDialog, setShowSignOutDialog] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [passwordData, setPasswordData] = useState({
    currentPassword: "",
    newPassword: "",
    confirmPassword: "",
  });
  const [isUpdatingPassword, setIsUpdatingPassword] = useState(false);
  const [isUpdatingProfile, setIsUpdatingProfile] = useState(false);

  const handleSaveProfile = async () => {
    setIsUpdatingProfile(true);
    try {
      await ApiService.put('/api/user/profile', {
        full_name: profileInfo.fullName
      });
      toast({
        title: "Profile updated",
        description: "Your profile information has been saved.",
      });
    } catch (error) {
      toast({
        title: "Error",
        description: "Failed to update profile. Please try again.",
        variant: "destructive",
      });
    } finally {
      setIsUpdatingProfile(false);
    }
  };

  const handleSaveAccount = () => {
    toast({
      title: "Settings saved",
      description: "Your notification preferences have been updated.",
    });
  };

  const handleChangePassword = () => {
    setPasswordData({
      currentPassword: "",
      newPassword: "",
      confirmPassword: "",
    });
    setShowPasswordDialog(true);
  };

  const handlePasswordUpdate = async () => {
    if (passwordData.newPassword !== passwordData.confirmPassword) {
      toast({
        title: "Error",
        description: "New passwords don't match.",
        variant: "destructive",
      });
      return;
    }

    if (passwordData.newPassword.length < 8) {
      toast({
        title: "Error",
        description: "Password must be at least 8 characters long.",
        variant: "destructive",
      });
      return;
    }

    setIsUpdatingPassword(true);
    try {
      const { error } = await updatePassword(passwordData.newPassword);
      
      if (error) {
        toast({
          title: "Error",
          description: error.message,
          variant: "destructive",
        });
        return;
      }

      toast({
        title: "Password updated",
        description: "Your password has been successfully updated.",
      });
      
      setShowPasswordDialog(false);
      setPasswordData({
        currentPassword: "",
        newPassword: "",
        confirmPassword: "",
      });
    } catch (error) {
      toast({
        title: "Error",
        description: "Failed to update password. Please try again.",
        variant: "destructive",
      });
    } finally {
      setIsUpdatingPassword(false);
    }
  };

  const handleSignOut = async () => {
    try {
      await signOut();
      toast({
        title: "Signed out",
        description: "You have been successfully signed out.",
      });
      setLocation('/');
    } catch (error) {
      toast({
        title: "Error",
        description: "Failed to sign out. Please try again.",
        variant: "destructive",
      });
    }
    setShowSignOutDialog(false);
  };

  const handleSubmitFeedback = () => {
    if (!feedback.trim()) return;

    // Create a well-formatted email message
    const subject = encodeURIComponent("StudyWise AI Feedback");
    const body = encodeURIComponent(`Dear StudyWise AI Support Team,

I have some feedback regarding StudyWise AI:

${feedback}

User Details:
- Email: ${user?.email || 'Not available'}
- Name: ${profileInfo.fullName || 'Not available'}

Best regards,
${profileInfo.fullName || 'StudyWise AI User'}`);

    // Create mailto link
    const mailtoLink = `mailto:mossaic_mw@yahoo.com?subject=${subject}&body=${body}`;

    // Open the email client
    window.location.href = mailtoLink;

    // Clear the feedback and show success message
    setFeedback("");
    toast({
      title: "Email client opened",
      description: "Your feedback has been prepared in your email client.",
    });
  };

  const handleDeleteAccount = async () => {
    try {
      await signOut();
      toast({
        title: "Account deletion requested",
        description: "Please contact support to complete account deletion.",
      });
      setLocation('/');
    } catch (error) {
      toast({
        title: "Error",
        description: "Failed to process request. Please try again.",
        variant: "destructive",
      });
    }
    setShowDeleteDialog(false);
  };

  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title="Settings" description="Your account, test preferences and AI usage." />

      {/* User Info Header */}
      <Card className="shadow-sm border-studywise-gray-200 mb-6">
        <CardContent className="p-6">
          <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
            <div className="flex min-w-0 items-center gap-3 sm:gap-4">
              <div className="flex h-16 w-16 flex-shrink-0 items-center justify-center overflow-hidden rounded-2xl border-2 border-studywise-gray-200 sm:h-20 sm:w-20">
                {profileInfo.avatarUrl ? (
                  <img
                    src={profileInfo.avatarUrl}
                    alt="Profile"
                    className="w-full h-full object-cover"
                    onError={(e) => {
                      // Fallback to initials if image fails to load
                      const target = e.target as HTMLElement;
                      target.style.display = 'none';
                      const parent = target.parentElement;
                      if (parent) {
                        parent.innerHTML = `<span class="text-xl font-semibold text-primary">${
                          profileInfo.fullName ? profileInfo.fullName.charAt(0).toUpperCase() :
                          profileInfo.email ? profileInfo.email.charAt(0).toUpperCase() : 'U'
                        }</span>`;
                        parent.classList.add('bg-primary/10');
                      }
                    }}
                  />
                ) : (
                  <div className="w-full h-full bg-primary/10 flex items-center justify-center">
                    <span className="text-xl font-semibold text-primary">
                      {profileInfo.fullName ? profileInfo.fullName.charAt(0).toUpperCase() :
                       profileInfo.email ? profileInfo.email.charAt(0).toUpperCase() : 'U'}
                    </span>
                  </div>
                )}
              </div>
              <div className="min-w-0">
                <h2 className="truncate text-xl font-semibold text-studywise-gray-900">
                  {profileInfo.fullName || 'User'}
                </h2>
                <p className="truncate text-studywise-gray-600">{profileInfo.email}</p>
                <p className="truncate text-sm text-studywise-gray-500">@{profileInfo.username}</p>
              </div>
            </div>
            <div className="flex md:block justify-end w-full md:w-auto">
              <Button 
                onClick={() => setShowSignOutDialog(true)}
                variant="outline"
                size="sm"
                className="border-red-300 text-red-600 hover:bg-red-50 mt-4 md:mt-0"
              >
                <LogOut className="w-4 h-4 mr-2" />
                Sign Out
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Profile Information */}
      <Card className="shadow-sm border-studywise-gray-200 mb-6">
        <div className="px-6 py-4 border-b border-studywise-gray-200">
          <h2 className="text-lg font-semibold text-studywise-gray-900">Profile Information</h2>
        </div>
        <CardContent className="p-6 space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div>
              <Label htmlFor="fullName" className="text-sm font-medium text-studywise-gray-700">
                Full Name
              </Label>
              <Input
                id="fullName"
                type="text"
                value={profileInfo.fullName}
                onChange={(e: React.ChangeEvent<HTMLInputElement>) => setProfileInfo({ ...profileInfo, fullName: e.target.value })}
                className="mt-2"
                placeholder="Enter your full name"
                disabled={isUpdatingProfile}
              />
            </div>
            <div>
              <Label htmlFor="username" className="text-sm font-medium text-studywise-gray-700">
                Username
              </Label>
              <Input
                id="username"
                type="text"
                value={profileInfo.username}
                onChange={(e: React.ChangeEvent<HTMLInputElement>) => setProfileInfo({ ...profileInfo, username: e.target.value })}
                className="mt-2"
                placeholder="Enter username"
                disabled
              />
            </div>
            <div className="md:col-span-2">
              <Label htmlFor="email" className="text-sm font-medium text-studywise-gray-700">
                Email Address
              </Label>
              <Input
                id="email"
                type="email"
                value={profileInfo.email}
                onChange={(e: React.ChangeEvent<HTMLInputElement>) => setProfileInfo({ ...profileInfo, email: e.target.value })}
                className="mt-2"
                placeholder="Enter email address"
                disabled
              />
            </div>
          </div>
          
          <div className="flex justify-end mt-6 pt-4 border-t border-studywise-gray-200">
            <Button 
              onClick={handleSaveProfile}
              disabled={isUpdatingProfile || !profileInfo.fullName.trim()}
              size="sm"
              className="bg-primary hover:bg-blue-600 gap-2"
            >
              {isUpdatingProfile ? (
                <RefreshCw className="w-4 h-4 animate-spin" />
              ) : (
                <Save className="w-4 h-4" />
              )}
              Save Profile
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Question Generation Settings */}
      <Card className="shadow-sm border-studywise-gray-200 mb-6">
        <div className="px-6 py-4 border-b border-studywise-gray-200 flex items-center gap-2">
          <SettingsIcon className="w-5 h-5 text-studywise-gray-600" />
          <h2 className="text-lg font-semibold text-studywise-gray-900">Question Generation</h2>
        </div>
        <CardContent className="p-6 space-y-6">
          <p className="text-sm text-studywise-gray-600">
            These settings apply to all future tests and exams generated from your documents.
          </p>

          <div className="space-y-6">
            {/* Question Type */}
            <div>
              <Label className="text-sm font-medium text-studywise-gray-700 block mb-3">
                Preferred Question Type
              </Label>
              <div className="grid grid-cols-3 gap-2 sm:gap-3">
                {[
                  { value: 'mcq', label: 'Multiple Choice' },
                  { value: 'true_false', label: 'True/False' },
                  { value: 'mixed', label: 'Mixed' },
                ].map(option => (
                  <label
                    key={option.value}
                    className={`flex min-h-11 items-center justify-center rounded-lg border-2 px-2 py-2.5 text-center text-sm cursor-pointer transition-all sm:p-3 sm:text-base ${
                      aiPreferences.default_question_type === option.value
                        ? 'border-primary bg-primary/5 text-primary font-medium'
                        : 'border-studywise-gray-200 text-studywise-gray-600 hover:border-studywise-gray-300'
                    }`}
                  >
                    <input
                      type="radio"
                      name="questionType"
                      value={option.value}
                      checked={aiPreferences.default_question_type === option.value}
                      onChange={(e) => setAiPreferences({ ...aiPreferences, default_question_type: e.target.value as any })}
                      className="sr-only"
                    />
                    <span>{option.label}</span>
                  </label>
                ))}
              </div>
            </div>

            {/* Difficulty */}
            <div>
              <Label className="text-sm font-medium text-studywise-gray-700 block mb-3">
                Default Difficulty
              </Label>
              <div className="grid grid-cols-3 gap-2 sm:gap-3">
                {[
                  { value: 'easy', label: 'Easy' },
                  { value: 'medium', label: 'Medium' },
                  { value: 'hard', label: 'Hard' },
                ].map(option => (
                  <label
                    key={option.value}
                    className={`flex min-h-11 items-center justify-center rounded-lg border-2 px-2 py-2.5 text-center text-sm cursor-pointer transition-all sm:p-3 sm:text-base ${
                      aiPreferences.default_difficulty === option.value
                        ? 'border-primary bg-primary/5 text-primary font-medium'
                        : 'border-studywise-gray-200 text-studywise-gray-600 hover:border-studywise-gray-300'
                    }`}
                  >
                    <input
                      type="radio"
                      name="difficulty"
                      value={option.value}
                      checked={aiPreferences.default_difficulty === option.value}
                      onChange={(e) => setAiPreferences({ ...aiPreferences, default_difficulty: e.target.value as any })}
                      className="sr-only"
                    />
                    <span>{option.label}</span>
                  </label>
                ))}
              </div>
            </div>

            {/* Questions count */}
            <div>
              <div className="flex justify-between mb-3">
                <Label className="text-sm font-medium text-studywise-gray-700">
                  Questions per Module
                </Label>
                <span className="text-sm font-bold text-primary">{aiPreferences.default_questions_per_module}</span>
              </div>
              <input
                type="range"
                min={5}
                max={30}
                step={5}
                value={aiPreferences.default_questions_per_module}
                onChange={(e) => setAiPreferences({ ...aiPreferences, default_questions_per_module: parseInt(e.target.value) })}
                className="w-full h-2 bg-gray-200 rounded-lg appearance-none cursor-pointer accent-primary"
              />
            </div>
          </div>

          <div className="flex justify-end pt-4 border-t border-studywise-gray-200">
            <Button 
              onClick={handleSaveAiPreferences}
              disabled={isSavingAi}
              size="sm"
              className="bg-primary hover:bg-blue-600 gap-2"
            >
              {isSavingAi ? (
                <RefreshCw className="w-4 h-4 animate-spin" />
              ) : (
                <Save className="w-4 h-4" />
              )}
              Save Question Preferences
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Install as an app */}
      <InstallAppCard />

      {/* AI usage and what it cost */}
      <UsageCard />

      {/* Support & Feedback */}
      <Card className="shadow-sm border-studywise-gray-200 mb-6">
        <div className="px-6 py-4 border-b border-studywise-gray-200">
          <h2 className="text-lg font-semibold text-studywise-gray-900">Support & Feedback</h2>
        </div>
        <CardContent className="p-6 space-y-6">
          <div className="space-y-3">
            <div>
              <h4 className="text-sm font-medium text-studywise-gray-900">Send Feedback</h4>
              <p className="text-sm text-studywise-gray-500 mb-3">Share your thoughts to help us improve StudyWise AI</p>
            </div>
            <Textarea
              placeholder="Tell us what you think about StudyWise AI or suggest improvements..."
              value={feedback}
              onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) => setFeedback(e.target.value)}
              className="min-h-[100px] resize-none"
            />
            <div className="flex justify-end">
              <Button 
                onClick={handleSubmitFeedback}
                disabled={!feedback.trim()}
                size="sm"
                className="bg-primary hover:bg-blue-600"
              >
                Submit Feedback
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Account Settings
      <Card className="shadow-sm border-studywise-gray-200 mb-6">
        <div className="px-6 py-4 border-b border-studywise-gray-200">
          <h2 className="text-lg font-semibold text-studywise-gray-900">Account & Security</h2>
        </div>
        <CardContent className="p-6 space-y-6">
          <div className="flex items-center justify-between">
            <div>
              <h4 className="text-sm font-medium text-studywise-gray-900">Change Password</h4>
              <p className="text-sm text-studywise-gray-500">Update your account password</p>
            </div>
            <Button 
              onClick={handleChangePassword}
              variant="outline"
              size="sm"
            >
              Change Password
            </Button>
          </div>
        </CardContent>
      </Card> */}

      {/* Notifications
      <Card className="shadow-sm border-studywise-gray-200 mb-6">
        <div className="px-6 py-4 border-b border-studywise-gray-200 flex items-center gap-2">
          <Bell className="w-5 h-5 text-studywise-gray-600" />
          <h2 className="text-lg font-semibold text-studywise-gray-900">Notifications</h2>
        </div>
        <CardContent className="p-6 space-y-6">
          <div className="flex items-center justify-between">
            <div>
              <h4 className="text-sm font-medium text-studywise-gray-900">Email Notifications</h4>
              <p className="text-sm text-studywise-gray-500">Receive updates about new features and tips</p>
            </div>
            <Switch
              checked={accountSettings.emailNotifications}
              onCheckedChange={(checked) => setAccountSettings({ ...accountSettings, emailNotifications: checked })}
            />
          </div>

          <div className="flex items-center justify-between">
            <div>
              <h4 className="text-sm font-medium text-studywise-gray-900">Push Notifications</h4>
              <p className="text-sm text-studywise-gray-500">Get notified about study reminders and achievements</p>
            </div>
            <Switch
              checked={accountSettings.pushNotifications}
              onCheckedChange={(checked) => setAccountSettings({ ...accountSettings, pushNotifications: checked })}
            />
          </div>

          <div className="flex items-center justify-between">
            <div>
              <h4 className="text-sm font-medium text-studywise-gray-900">Weekly Digest</h4>
              <p className="text-sm text-studywise-gray-500">Receive a weekly summary of your study progress</p>
            </div>
            <Switch
              checked={accountSettings.weeklyDigest}
              onCheckedChange={(checked) => setAccountSettings({ ...accountSettings, weeklyDigest: checked })}
            />
          </div>

          <div className="flex justify-end pt-4 border-t border-studywise-gray-200">
            <Button 
              onClick={handleSaveAccount}
              size="sm"
              className="bg-primary hover:bg-blue-600"
            >
              Save Notification Settings
            </Button>
          </div>
        </CardContent>
      </Card> */}

      {/* Privacy Settings */}
      <Card className="shadow-sm border-studywise-gray-200 mb-6">
        <div className="px-6 py-4 border-b border-studywise-gray-200">
          <h2 className="text-lg font-semibold text-studywise-gray-900">Privacy & Data</h2>
        </div>
        <CardContent className="p-6 space-y-6">
          {/* <div className="flex items-center justify-between">
            <div>
              <h4 className="text-sm font-medium text-studywise-gray-900">Data Collection</h4>
              <p className="text-sm text-studywise-gray-500">Allow anonymous usage data collection for service improvement</p>
            </div>
            <Switch
              checked={privacySettings.dataCollection}
              onCheckedChange={(checked) => setPrivacySettings({ ...privacySettings, dataCollection: checked })}
            />
          </div>

          <div className="flex items-center justify-between">
            <div>
              <h4 className="text-sm font-medium text-studywise-gray-900">Analytics Tracking</h4>
              <p className="text-sm text-studywise-gray-500">Enable analytics to help us understand how you use the app</p>
            </div>
            <Switch
              checked={privacySettings.analyticsTracking}
              onCheckedChange={(checked) => setPrivacySettings({ ...privacySettings, analyticsTracking: checked })}
            />
          </div> */}

          {/* <div className="border-t border-studywise-gray-200 pt-6"> */}
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <h4 className="text-sm font-medium text-red-600">Delete Account</h4>
                <p className="text-sm text-studywise-gray-500">Permanently delete your account and all associated data</p>
              </div>
              <Button 
                onClick={() => setShowDeleteDialog(true)}
                variant="outline"
                size="sm"
                className="w-full flex-shrink-0 border-red-300 text-red-600 hover:bg-red-50 sm:w-auto"
              >
                Delete Account
              </Button>
            </div>
          {/* </div> */}
        </CardContent>
      </Card>

      {/* Sign Out Dialog */}
      <AlertDialog open={showSignOutDialog} onOpenChange={setShowSignOutDialog}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Sign Out</AlertDialogTitle>
            <AlertDialogDescription>
              Are you sure you want to sign out of your account?
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction 
              onClick={handleSignOut}
              className="bg-red-600 hover:bg-red-700"
            >
              Sign Out
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Change Password Dialog */}
      <AlertDialog open={showPasswordDialog} onOpenChange={setShowPasswordDialog}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Change Password</AlertDialogTitle>
            <AlertDialogDescription>
              Enter your current password and choose a new one.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="space-y-4 py-4">
            <div>
              <Label htmlFor="currentPassword" className="text-sm font-medium text-studywise-gray-700">
                Current Password
              </Label>
              <Input
                id="currentPassword"
                type="password"
                className="mt-2"
                placeholder="Enter current password"
                value={passwordData.currentPassword}
                onChange={(e: React.ChangeEvent<HTMLInputElement>) => setPasswordData({ ...passwordData, currentPassword: e.target.value })}
                disabled={isUpdatingPassword}
              />
            </div>
            <div>
              <Label htmlFor="newPassword" className="text-sm font-medium text-studywise-gray-700">
                New Password
              </Label>
              <Input
                id="newPassword"
                type="password"
                className="mt-2"
                placeholder="Enter new password"
                value={passwordData.newPassword}
                onChange={(e: React.ChangeEvent<HTMLInputElement>) => setPasswordData({ ...passwordData, newPassword: e.target.value })}
                disabled={isUpdatingPassword}
              />
            </div>
            <div>
              <Label htmlFor="confirmPassword" className="text-sm font-medium text-studywise-gray-700">
                Confirm New Password
              </Label>
              <Input
                id="confirmPassword"
                type="password"
                className="mt-2"
                placeholder="Confirm new password"
                value={passwordData.confirmPassword}
                onChange={(e: React.ChangeEvent<HTMLInputElement>) => setPasswordData({ ...passwordData, confirmPassword: e.target.value })}
                disabled={isUpdatingPassword}
              />
            </div>
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isUpdatingPassword}>Cancel</AlertDialogCancel>
            <AlertDialogAction 
              onClick={handlePasswordUpdate}
              disabled={isUpdatingPassword || !passwordData.newPassword || !passwordData.confirmPassword}
              className="bg-primary hover:bg-blue-600"
            >
              {isUpdatingPassword ? "Updating..." : "Change Password"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Delete Account Dialog */}
      <AlertDialog open={showDeleteDialog} onOpenChange={setShowDeleteDialog}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="text-red-600">Delete Account</AlertDialogTitle>
            <AlertDialogDescription>
              This action cannot be undone. This will permanently delete your account and remove all your data from our servers.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction 
              onClick={handleDeleteAccount}
              className="bg-red-600 hover:bg-red-700"
            >
              Delete Account
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
