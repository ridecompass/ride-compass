interface ShortLabelProps {
  /** 読み上げる名前。 */
  label: string;
  /** 見せる短い名前。無ければ`label`を見せる。 */
  short?: string | null;
  className?: string;
}

/** 狭い所に短い名前を見せ、読み上げは元の名前にする（短い名前は略した語で、読み上げでは何のことか分からない）。 */
export function ShortLabel({ label, short, className }: ShortLabelProps) {
  if (short == null || short === label) return <span className={className}>{label}</span>;
  return (
    <span className={className}>
      <span aria-hidden="true">{short}</span>
      <span className="sr-only">{label}</span>
    </span>
  );
}
