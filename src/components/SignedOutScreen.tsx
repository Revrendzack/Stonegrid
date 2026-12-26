import React, { useState } from 'react';
import { Layers, Box, Compass, Printer } from 'lucide-react';

interface SignedOutScreenProps {
  onSignIn: () => Promise<void>;
  isSigningIn: boolean;
  notice: string | null;
}

export const SignedOutScreen: React.FC<SignedOutScreenProps> = ({
  onSignIn,
  isSigningIn,
  notice,
}) => {
  const [imgFailed, setImgFailed] = useState(false);

  return (
    <div className="min-h-screen bg-[#0D0E11] text-[#F1F3F5] flex flex-col">
      {/* Clean 3-zone top bar */}
      <header className="h-16 px-8 border-b border-white/[0.08] flex items-center justify-between gap-8 shrink-0">
        <span className="font-display text-xl font-bold tracking-tight text-white whitespace-nowrap shrink-0">
          Stonegrid
        </span>
        <div className="hidden md:flex items-center gap-6 text-sm text-[#9CA3AF]">
          <span className="whitespace-nowrap">Google Drive STLs</span>
          <span className="whitespace-nowrap">Custom Bases</span>
          <span className="whitespace-nowrap">Multi-Floor 2D &amp; 3D</span>
          <span className="whitespace-nowrap">SQLite Inventory</span>
        </div>
        <div className="shrink-0">
          <button
            type="button"
            onClick={onSignIn}
            disabled={isSigningIn}
            className="px-4 py-2 text-sm font-medium text-[#0D0E11] bg-[#F59E0B] hover:bg-[#D97706] rounded-lg transition-colors whitespace-nowrap shrink-0 disabled:opacity-60"
          >
            {isSigningIn ? 'Connecting...' : 'Connect Google Drive'}
          </button>
        </div>
      </header>

      {/* Full-viewport 2-column architectural split */}
      <main className="flex-1 grid grid-cols-1 lg:grid-cols-12 items-stretch">
        {/* Left: Editorial brief + official Sign in with Google button */}
        <section className="lg:col-span-5 px-8 py-12 lg:px-14 lg:py-16 flex flex-col justify-between border-b lg:border-b-0 lg:border-r border-white/[0.08]">
          <div className="max-w-lg">
            <p className="text-xs font-medium tracking-wide text-[#F59E0B] mb-4">
              Dungeon Blocks CAD · 3D Print Forge
            </p>
            <h1 className="font-display text-4xl xl:text-5xl font-bold tracking-tight text-white leading-[1.08] [text-wrap:balance]">
              Build multi-floor dungeons from your own STL blocks.
            </h1>
            <p className="mt-5 text-[15px] leading-relaxed text-[#A1A8B3]">
              Connect Google Drive to import your existing Dungeon Blocks library, snap
              multi-floor rooms together in 2D or 3D, walk them in first-person, and export
              combined print-ready STLs with custom interlocking bases.
            </p>

            <div className="mt-8 space-y-3">
              <button
                type="button"
                onClick={onSignIn}
                disabled={isSigningIn}
                className="gsi-material-button w-full sm:w-auto min-w-[260px]"
              >
                <div className="gsi-material-button-state" />
                <div className="gsi-material-button-content-wrapper">
                  <div className="gsi-material-button-icon">
                    <svg
                      version="1.1"
                      xmlns="http://www.w3.org/2000/svg"
                      viewBox="0 0 48 48"
                      style={{ display: 'block' }}
                    >
                      <path
                        fill="#EA4335"
                        d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
                      />
                      <path
                        fill="#4285F4"
                        d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
                      />
                      <path
                        fill="#FBBC05"
                        d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
                      />
                      <path
                        fill="#34A853"
                        d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l7.98-6.19C6.51 42.62 14.62 48 24 48z"
                      />
                      <path fill="none" d="M0 0h48v48H0z" />
                    </svg>
                  </div>
                  <span className="gsi-material-button-contents">
                    {isSigningIn ? 'Signing in with Google...' : 'Sign in with Google'}
                  </span>
                </div>
              </button>

              <p className="text-xs text-[#808896]">
                Read-only access to Google Drive to browse and import your .stl folders.
                Maps, cached STLs, and printed inventory are stored in your local SQLite database.
              </p>

              {notice && (
                <div
                  role="alert"
                  className="mt-4 p-3.5 rounded-lg bg-amber-500/10 border border-amber-500/30 text-sm text-amber-200"
                >
                  {notice}
                </div>
              )}
            </div>
          </div>

          {/* 4-point capability summary */}
          <div className="mt-12 pt-8 border-t border-white/[0.08] grid grid-cols-1 sm:grid-cols-2 gap-6">
            <div>
              <div className="flex items-center gap-2 text-sm font-semibold text-white">
                <Box className="w-4 h-4 text-[#F59E0B] shrink-0" />
                <span>Drive &amp; Local STLs</span>
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-[#9CA3AF]">
                Import folders from Google Drive or upload extra .stl files straight into your vault.
              </p>
            </div>
            <div>
              <div className="flex items-center gap-2 text-sm font-semibold text-white">
                <Layers className="w-4 h-4 text-[#F59E0B] shrink-0" />
                <span>Custom Base Studio</span>
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-[#9CA3AF]">
                Generate interlocking bases with custom cell sizes, clearance, and magnet bosses.
              </p>
            </div>
            <div>
              <div className="flex items-center gap-2 text-sm font-semibold text-white">
                <Compass className="w-4 h-4 text-[#F59E0B] shrink-0" />
                <span>2D, 3D &amp; First-Person</span>
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-[#9CA3AF]">
                Draft fast on a multi-floor grid, sculpt in 3D, and walk corridors with torchlight.
              </p>
            </div>
            <div>
              <div className="flex items-center gap-2 text-sm font-semibold text-white">
                <Printer className="w-4 h-4 text-[#F59E0B] shrink-0" />
                <span>Combine &amp; Track Prints</span>
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-[#9CA3AF]">
                Merge clusters into bed-sized combined STLs and skip blocks you already printed.
              </p>
            </div>
          </div>
        </section>

        {/* Right: Studio Hero Photograph */}
        <section className="lg:col-span-7 relative bg-[#14161B] min-h-[340px] lg:min-h-0 overflow-hidden">
          {!imgFailed ? (
            <img
              src="/src/assets/images/dungeon_blocks_studio_hero_1798244078669.jpg"
              alt="Modular 3D-printed dark stone dungeon blocks interlocked in a precision grid base tray"
              referrerPolicy="no-referrer"
              onError={() => setImgFailed(true)}
              className="w-full h-full object-cover"
            />
          ) : (
            <div className="w-full h-full flex items-center justify-center bg-gradient-to-br from-[#191C24] to-[#0D0E11] p-12">
              <div className="text-center max-w-md">
                <Box className="w-12 h-12 text-[#F59E0B] mx-auto mb-4" />
                <p className="font-display text-xl font-semibold text-white">
                  Modular 3D-Printed Dungeon Blocks
                </p>
              </div>
            </div>
          )}
          <div className="absolute inset-0 bg-gradient-to-t from-[#0D0E11]/85 via-[#0D0E11]/15 to-transparent pointer-events-none" />
          <div className="absolute bottom-8 left-8 right-8 flex flex-wrap items-end justify-between gap-4">
            <div>
              <p className="text-xs font-mono-tabular text-[#D1D5DB]">
                38.1mm Dungeon Blocks Standard · 25.4mm &amp; 50.8mm Supported
              </p>
              <p className="mt-1 text-sm text-white/90 font-medium">
                Self-hosted SQLite storage ready for Docker on Unraid
              </p>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
};
