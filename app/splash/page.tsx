"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { motion } from "motion/react";
import FlutedGlassRefraction from "@/components/FlutedGlassRefraction";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";

// TITLE: SPLASH SCREEN
export default function SplashPage() {
  const router = useRouter();

  useEffect(() => {
    const timer = window.setTimeout(async () => {
      try {
        const supabase = getSupabaseBrowserClient();
        const { data: sessionData } = await supabase.auth.getSession();
        if (!sessionData.session) {
          router.replace("/login");
          return;
        }

        const postAuthPath = `/post-auth?next=${encodeURIComponent("/dashboard")}`;
        const { data: assuranceData } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
        router.replace(assuranceData?.currentLevel === "aal2" ? postAuthPath : `/mfa?next=${encodeURIComponent(postAuthPath)}`);
      } catch {
        router.replace("/login");
      }
    }, 2200);

    return () => window.clearTimeout(timer);
  }, [router]);

  return (
    <main className="splash-shell">
      <div className="splash-background" aria-hidden="true" />
      <motion.div
        className="splash-glass-panel"
        initial={{ opacity: 0, x: 72, scale: 0.96, filter: "blur(12px)" }}
        animate={{ opacity: 1, x: 0, scale: 1, filter: "blur(0px)" }}
        transition={{ duration: 0.9, ease: [0.22, 1, 0.36, 1] }}
      >
        <FlutedGlassRefraction src="/splash-bg.jpeg" alt="" flutes={30} className="splash-panel-glass" />
        <div className="splash-content">
          <motion.div
            className="splash-copy"
            initial={{ opacity: 0, y: 24 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.28, duration: 0.7, ease: [0.22, 1, 0.36, 1] }}
          >
            <h1>Your workspace, connected.</h1>
            <p className="splash-caption">Stay on top of members, bookings, visitors, and workspace operations from one calm command centre.</p>
          </motion.div>
        </div>
      </motion.div>
    </main>
  );
}
