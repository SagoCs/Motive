interface BootMark {
  name: string;
  t: number;
}

const marks: BootMark[] = [];

export const mark = (name: string): void => {
  marks.push({ name, t: performance.now() });
  (window as unknown as { __bootMarks?: BootMark[] }).__bootMarks = marks;
};
