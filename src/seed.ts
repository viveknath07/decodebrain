import type { Db } from "./db.ts";

/** Initial course library. Sections only: no playlists, videos or progress are invented. */
export const SECTIONS: ReadonlyArray<{ code: string; title: string }> = [
  { code: "00", title: "Getting Started" },
  { code: "01", title: "Core Python - Basic to Advanced" },
  { code: "02", title: "DSA in Python - Basic to Advanced" },
  { code: "03", title: "DSA Coding Practice - Basic to Advanced" },
  { code: "04", title: "Complete NumPy - Basic to Advanced" },
  { code: "05", title: "Complete Pandas - Basic to Advanced" },
  { code: "06", title: "EDA & Feature Engineering - Basic to Advanced" },
  { code: "07", title: "ML Coding Practice - Basic to Advanced" },
  { code: "08", title: "Calculus and Optimization - Basic to Advanced" },
  { code: "09", title: "Linear Algebra - Basic to Advanced" },
  { code: "10", title: "Statistics and Probability - Basic to Advanced" },
  { code: "11", title: "Machine Learning - Basic to Advanced" },
  { code: "12", title: "Deep Learning - Basic to Advanced" },
  { code: "13", title: "Generative AI - Basic to Advanced" },
  { code: "14", title: "AI Development Tools - Basic to Advanced" },
  { code: "15", title: "ML Model Deployment - Basic to Advanced" },
  { code: "16", title: "Recommendation Engine - Basic to Advanced" },
  { code: "17", title: "ML Design Interview - Basic to Advanced" },
];

/** Safe to call on every startup: existing sections (matched by title) are left untouched. */
export function seedCourseSections(db: Db): number {
  const insert = db.prepare("INSERT OR IGNORE INTO sections (position, code, title) VALUES (?, ?, ?)");
  let added = 0;
  SECTIONS.forEach((s, i) => {
    const result = insert.run(i, s.code, s.title) as { changes?: number | bigint };
    added += Number(result.changes ?? 0);
  });
  return added;
}
