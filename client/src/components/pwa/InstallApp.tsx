import { useCallback, useEffect, useState } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/contexts/AuthContext";
import { Check, Download, Share, Smartphone, X } from "lucide-react";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
}

const DISMISS_KEY = "studywise-install-banner-dismissed";

function isStandalone(): boolean {
  if (typeof window === "undefined") return false;
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    window.matchMedia("(display-mode: fullscreen)").matches ||
    (window.navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

function isIOSDevice(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent;
  return /iphone|ipad|ipod/i.test(ua) || (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1);
}

function readDismissed(): boolean {
  try {
    return localStorage.getItem(DISMISS_KEY) === "1";
  } catch {
    return false;
  }
}

function rememberDismissed(): void {
  try {
    localStorage.setItem(DISMISS_KEY, "1");
  } catch {
    // Storage unavailable: the banner simply reappears next time
  }
}

let deferredPrompt: BeforeInstallPromptEvent | null = null;
let installed = false;
let storeInitialized = false;
const subscribers = new Set<() => void>();

function notifySubscribers(): void {
  subscribers.forEach((fn) => fn());
}

function ensureStore(): void {
  if (storeInitialized || typeof window === "undefined") return;
  storeInitialized = true;
  installed = isStandalone();

  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    deferredPrompt = event as BeforeInstallPromptEvent;
    notifySubscribers();
  });

  window.addEventListener("appinstalled", () => {
    installed = true;
    deferredPrompt = null;
    notifySubscribers();
  });

  window.matchMedia("(display-mode: standalone)").addEventListener?.("change", () => {
    installed = isStandalone();
    if (installed) deferredPrompt = null;
    notifySubscribers();
  });
}

function useInstallPrompt() {
  const [, forceUpdate] = useState(0);

  useEffect(() => {
    ensureStore();
    const onChange = () => forceUpdate((n) => n + 1);
    subscribers.add(onChange);
    onChange();
    return () => {
      subscribers.delete(onChange);
    };
  }, []);

  const promptInstall = useCallback(async (): Promise<"accepted" | "dismissed" | "unavailable"> => {
    if (!deferredPrompt) return "unavailable";
    const event = deferredPrompt;
    await event.prompt();
    const { outcome } = await event.userChoice;
    deferredPrompt = null;
    notifySubscribers();
    return outcome;
  }, []);

  return {
    canPrompt: Boolean(deferredPrompt) && !installed,
    installed,
    isIOS: isIOSDevice(),
    promptInstall,
  };
}

export function InstallBanner() {
  const { user } = useAuth();
  const { toast } = useToast();
  const { canPrompt, installed, isIOS, promptInstall } = useInstallPrompt();
  const [dismissed, setDismissed] = useState(readDismissed);

  if (!user || installed || dismissed) return null;

  const showIOSHint = isIOS && !canPrompt;
  if (!canPrompt && !showIOSHint) return null;

  const dismiss = () => {
    rememberDismissed();
    setDismissed(true);
  };

  const handleInstall = async () => {
    const outcome = await promptInstall();
    if (outcome === "accepted") {
      toast({
        title: "StudyWise installed",
        description: "Open it from your home screen for the full-screen app experience.",
      });
    }
  };

  return (
    <div className="fixed inset-x-3 bottom-3 z-[70] mx-auto max-w-md rounded-xl border border-studywise-gray-200 bg-white p-3 shadow-lg sm:inset-x-auto sm:right-4">
      <div className="flex items-start gap-3">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
          {canPrompt ? <Download className="h-5 w-5" aria-hidden="true" /> : <Share className="h-5 w-5" aria-hidden="true" />}
        </div>
        <div className="min-w-0 flex-1">
          {canPrompt ? (
            <>
              <p className="text-sm font-semibold text-studywise-gray-900">Install StudyWise</p>
              <p className="text-xs text-studywise-gray-600">
                Add it to your home screen and keep your library saved on this device.
              </p>
              <Button size="sm" className="mt-2 h-8 bg-primary hover:bg-blue-600" onClick={handleInstall}>
                Install
              </Button>
            </>
          ) : (
            <>
              <p className="text-sm font-semibold text-studywise-gray-900">Install StudyWise on iPhone</p>
              <p className="text-xs text-studywise-gray-600">
                Tap the Share icon, then <span className="font-medium">Add to Home Screen</span>.
              </p>
            </>
          )}
        </div>
        <button
          onClick={dismiss}
          aria-label="Dismiss install prompt"
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-studywise-gray-500 hover:bg-studywise-gray-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

export function InstallAppCard() {
  const { toast } = useToast();
  const { canPrompt, installed, isIOS, promptInstall } = useInstallPrompt();

  const handleInstall = async () => {
    const outcome = await promptInstall();
    if (outcome === "accepted") {
      toast({
        title: "StudyWise installed",
        description: "Open it from your home screen for the full-screen app experience.",
      });
    }
  };

  return (
    <Card className="shadow-sm border-studywise-gray-200 mb-6">
      <div className="px-6 py-4 border-b border-studywise-gray-200 flex items-center gap-2">
        <Smartphone className="w-5 h-5 text-studywise-gray-600" />
        <h2 className="text-lg font-semibold text-studywise-gray-900">Mobile App</h2>
      </div>
      <CardContent className="p-6">
        {installed ? (
          <div className="flex items-center gap-3">
            <Check className="w-5 h-5 shrink-0 text-green-600" aria-hidden="true" />
            <div>
              <p className="text-sm font-medium text-studywise-gray-900">StudyWise is installed on this device</p>
              <p className="text-sm text-studywise-gray-500">Open it from your home screen for the full-screen app experience.</p>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <p className="text-sm font-medium text-studywise-gray-900">Install StudyWise</p>
              {canPrompt ? (
                <p className="text-sm text-studywise-gray-500">
                  Add StudyWise to your home screen. Your library and opened courses stay saved on this device for offline use.
                </p>
              ) : isIOS ? (
                <p className="text-sm text-studywise-gray-500">
                  On iPhone or iPad: tap the Share icon, then <span className="font-medium">Add to Home Screen</span>.
                </p>
              ) : (
                <p className="text-sm text-studywise-gray-500">
                  Open your browser menu and choose <span className="font-medium">Install app</span> or{" "}
                  <span className="font-medium">Add to Home Screen</span>.
                </p>
              )}
            </div>
            {canPrompt && (
              <Button
                onClick={handleInstall}
                size="sm"
                className="w-full gap-2 bg-primary hover:bg-blue-600 sm:w-auto"
              >
                <Download className="w-4 h-4" aria-hidden="true" />
                Install App
              </Button>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
