"use client";

import { useEffect, useState } from "react";

export function IllosEmailEmptyState({ className = "" }: { className?: string }) {
  const [svgMarkup, setSvgMarkup] = useState("");

  useEffect(() => {
    let active = true;
    fetch("/illos-email.svg")
      .then((response) => response.ok ? response.text() : "")
      .then((markup) => {
        if (active) setSvgMarkup(markup);
      })
      .catch(() => {
        if (active) setSvgMarkup("");
      });
    return () => { active = false; };
  }, []);

  return <div className={`table-empty-illos ${className}`.trim()} aria-label="Email delivery illustration" dangerouslySetInnerHTML={{ __html: svgMarkup }} />;
}
