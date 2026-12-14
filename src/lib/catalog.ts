export const LEVELS = ["Junior", "Mid", "Senior"] as const;
export type Level = (typeof LEVELS)[number];

export const TRACKS = ["Frontend", "A+", "A+ cert exam"] as const;
export type Track = (typeof TRACKS)[number];

export const QUIZ_LENGTHS = [5, 10, 15, 20, 25, "Unlimited"] as const;
export type QuizLength = (typeof QUIZ_LENGTHS)[number];

export const SUBJECTS = {
  Frontend: [
    "HTML",
    "CSS / Less / Sass",
    "JavaScript",
    "TypeScript",
    "React",
    "Next.js",
    "APIs & Fetch",
    "Browser APIs / DOM",
    "Accessibility",
    "Performance",
    "Testing",
    "Tooling",
  ],
  "A+": [
    "Hardware",
    "Networking",
    "Mobile Devices",
    "Printers",
    "Virtualization & Cloud",
    "Operating Systems",
    "Security",
    "Software Troubleshooting",
    "Operational Procedures",
  ],
  "A+ cert exam": [
    "Core 1: Mobile Devices",
    "Core 1: Networking",
    "Core 1: Hardware",
    "Core 1: Virtualization and Cloud Computing",
    "Core 1: Hardware and Network Troubleshooting",
    "Core 2: Operating Systems",
    "Core 2: Security",
    "Core 2: Software Troubleshooting",
    "Core 2: Operational Procedures",
  ],
} as const satisfies Record<Track, readonly string[]>;

export type SubjectForTrack<T extends Track> = (typeof SUBJECTS)[T][number];
