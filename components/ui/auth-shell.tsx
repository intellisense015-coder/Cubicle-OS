"use client";

import { motion } from "motion/react";
import { Logo } from "@/components/ui/logo";
import { ThemeToggle } from "@/components/ui/theme-toggle";
import FlutedGlassRefraction from "@/components/FlutedGlassRefraction";

// TITLE: AUTHENTICATION SHELL
export function AuthShell({ title, description, asideTitle, asideCopy, step = 0, children, variant = "default", showGlassPattern = false }) {
  return (
    <main className={`auth-shell auth-with-glass ${variant === "login" ? "auth-login" : ""}`}>
      <div className="auth-topbar"><Logo /><ThemeToggle variant={variant === "login" ? "segmented" : "default"} /></div>
      <div className="auth-layout">
        <motion.aside className="auth-aside" initial={{ opacity: 0, x: -18 }} animate={{ opacity: 1, x: 0 }} transition={{ duration: 0.6 }}>
          <FlutedGlassRefraction src="/left-panel-bg-2.jpg" alt="" flutes={30} className="auth-left-panel-fluted-glass" />
          <div className="auth-aside-brand"><Logo /></div>
          <div className="auth-aside-copy"><h2>{asideTitle}</h2><p>{asideCopy}</p></div>
          <div className="aside-footer"><div className="progress-dots">{[1, 2, 3].map((dot) => <span key={dot} className={dot <= (step || 0) ? "active" : ""} />)}</div><span>Secure access flow</span></div>
        </motion.aside>
        <section className="auth-panel"><div className="auth-panel-inner"><div className="auth-heading"><h1>{title}</h1><p>{description}</p></div>{children}</div></section>
      </div>
    </main>
  );
}
