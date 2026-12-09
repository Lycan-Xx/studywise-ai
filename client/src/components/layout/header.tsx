import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "wouter";
import { FaChevronLeft } from "react-icons/fa";
import { Brain, UserRound, X } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";

const navItems = [
  { label: "Dashboard", to: "/dashboard" },
  { label: "Library", to: "/library" },
  { label: "Scores", to: "/results" },
];

/** The signed-in user's picture, or a plain person icon when there is none or it fails to load. */
function Avatar({ className, iconClassName }: { className: string; iconClassName: string }) {
  const { user } = useAuth();
  const [failed, setFailed] = useState(false);
  const google = user?.identities?.find((identity: any) => identity.provider === "google");
  const url: string | undefined =
    user?.user_metadata?.avatar_url || user?.user_metadata?.picture || user?.user_metadata?.photoURL || google?.identity_data?.picture;

  return (
    <span className={`flex items-center justify-center overflow-hidden rounded-lg border border-studywise-gray-200 bg-white ${className}`}>
      {url && !failed ? (
        <img src={url} alt="" className="h-full w-full object-cover" onError={() => setFailed(true)} />
      ) : (
        <UserRound className={iconClassName} aria-hidden="true" />
      )}
    </span>
  );
}

export function Header(): JSX.Element {
  const [location] = useLocation();
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const firstMobileLinkRef = useRef<HTMLAnchorElement | null>(null);

  const closeMenu = () => setIsMenuOpen(false);

  // Close on Escape, and whenever the page changes
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeMenu();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  useEffect(closeMenu, [location]);

  // Focus the first link once the panel has slid in
  useEffect(() => {
    if (!isMenuOpen) return;
    const id = window.setTimeout(() => firstMobileLinkRef.current?.focus(), 220);
    return () => window.clearTimeout(id);
  }, [isMenuOpen]);

  const isActive = (path: string) => (path === "/" ? location === "/" : location.startsWith(path));

  return (
    <header className="px-4 py-3 sm:px-6 lg:px-8">
      {/* DESKTOP */}
      <div className="hidden md:block">
        <div className="mx-auto max-w-7xl rounded-xl border border-studywise-gray-200 bg-white shadow-sm">
          <nav className="mx-auto grid h-16 max-w-[1200px] grid-cols-3 items-center">
            <div className="flex items-center gap-6 pl-4">
              <Link
                href="/dashboard"
                className="inline-flex flex-col items-start justify-center focus:outline-none"
                aria-current={isActive("/dashboard") ? "page" : undefined}
              >
                <span className={`text-base font-medium ${isActive("/dashboard") ? "text-studywise-gray-900" : "text-studywise-gray-600"}`}>
                  Dashboard
                </span>
                <div className={`nav-pill mt-2 ${isActive("/dashboard") ? "nav-pill--active" : ""}`} aria-hidden />
              </Link>
            </div>

            <Link href="/" className="nav-logo flex items-center justify-center gap-2 text-xl font-bold tracking-tight transition-colors hover:text-primary">
              <Brain className="h-6 w-6 text-primary" aria-hidden="true" />
              <span>StudyWise AI</span>
            </Link>

            <div className="flex items-center justify-end gap-6 pr-4">
              {navItems.slice(1).map((item) => (
                <Link
                  href={item.to}
                  key={item.to}
                  className="inline-flex flex-col items-center focus:outline-none"
                  aria-current={isActive(item.to) ? "page" : undefined}
                >
                  <span className={`text-base font-medium ${isActive(item.to) ? "text-studywise-gray-900" : "text-studywise-gray-600"}`}>
                    {item.label}
                  </span>
                  <div className={`nav-pill mt-2 ${isActive(item.to) ? "nav-pill--active" : ""}`} aria-hidden />
                </Link>
              ))}

              <Link
                href="/settings"
                className="ml-2 rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                aria-label="Settings"
                aria-current={isActive("/settings") ? "page" : undefined}
              >
                <Avatar
                  className={`h-10 w-10 ${isActive("/settings") ? "border-primary ring-2 ring-primary/20" : "hover:border-studywise-gray-300"}`}
                  iconClassName={`h-5 w-5 ${isActive("/settings") ? "text-primary" : "text-studywise-gray-600"}`}
                />
              </Link>
            </div>
          </nav>
        </div>
      </div>

      {/* MOBILE */}
      <div className="md:hidden">
        <div className="relative flex h-14 items-center justify-end rounded-xl border border-studywise-gray-200 bg-white px-3 shadow-sm">
          <Link href="/dashboard" className="absolute left-1/2 flex -translate-x-1/2 items-center gap-2 font-semibold text-studywise-gray-900">
            <Brain className="h-5 w-5 text-primary" aria-hidden="true" />
            <span>StudyWise AI</span>
          </Link>
          <button
            onClick={() => setIsMenuOpen(true)}
            aria-expanded={isMenuOpen}
            aria-controls="mobile-nav-panel"
            aria-label="Open menu"
            className="flex h-9 w-9 items-center justify-center rounded-md border border-studywise-gray-300 bg-white text-studywise-gray-800 hover:bg-studywise-gray-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
          >
            {/* Points left: the menu slides in from the right */}
            <FaChevronLeft aria-hidden="true" />
          </button>
        </div>

        {/* Overlay */}
        <div
          onClick={closeMenu}
          className={`fixed inset-0 z-[60] bg-black/30 transition-opacity duration-300 ${isMenuOpen ? "pointer-events-auto opacity-100" : "pointer-events-none opacity-0"}`}
          aria-hidden="true"
        />

        {/* Panel from the right; hidden from screen readers and tabbing while closed */}
        <aside
          id="mobile-nav-panel"
          className={`fixed right-0 top-0 z-[60] flex h-full w-72 max-w-[85vw] flex-col bg-white shadow-xl transition-transform duration-300 ${
            isMenuOpen ? "translate-x-0" : "invisible translate-x-full"
          }`}
          role="dialog"
          aria-modal="true"
          aria-label="Menu"
        >
          <div className="flex items-center justify-between border-b border-studywise-gray-200 px-4 py-3">
            <span className="font-semibold text-studywise-gray-900">Menu</span>
            <button
              onClick={closeMenu}
              aria-label="Close menu"
              className="flex h-10 w-10 items-center justify-center rounded-lg text-studywise-gray-600 hover:bg-studywise-gray-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
            >
              <X className="h-5 w-5" aria-hidden="true" />
            </button>
          </div>

          <nav className="flex flex-col gap-1 p-3">
            {navItems.map((it, idx) => (
              <Link
                href={it.to}
                key={it.to}
                ref={idx === 0 ? firstMobileLinkRef : undefined}
                className={`rounded-lg px-4 py-3 text-base font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 ${
                  isActive(it.to) ? "bg-primary/10 text-primary" : "text-studywise-gray-700 hover:bg-studywise-gray-100"
                }`}
                onClick={closeMenu}
                aria-current={isActive(it.to) ? "page" : undefined}
              >
                {it.label}
              </Link>
            ))}
          </nav>

          <div className="mt-auto border-t border-studywise-gray-200 p-3">
            <Link
              href="/settings"
              className={`flex items-center gap-3 rounded-lg px-4 py-3 font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 ${
                isActive("/settings") ? "bg-primary/10 text-primary" : "text-studywise-gray-700 hover:bg-studywise-gray-100"
              }`}
              onClick={closeMenu}
              aria-current={isActive("/settings") ? "page" : undefined}
            >
              <Avatar className="h-9 w-9" iconClassName="h-5 w-5 text-studywise-gray-600" />
              Settings
            </Link>
          </div>
        </aside>
      </div>
    </header>
  );
}
