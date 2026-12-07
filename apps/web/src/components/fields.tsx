import { useEffect, useRef, useState, type ReactNode } from "react";

export function Text(props: { label: string; value: string; onChange: (v: string) => void; type?: string; placeholder?: string; hint?: ReactNode }) {
  return (
    <label className="field">
      <span>{props.label}</span>
      <input type={props.type ?? "text"} value={props.value} placeholder={props.placeholder} onChange={(e) => props.onChange(e.target.value)} />
      {props.hint && <small className="muted">{props.hint}</small>}
    </label>
  );
}

export function Num(props: { label: string; value: number; onChange: (v: number) => void; min?: number; max?: number; step?: number; hint?: ReactNode }) {
  return (
    <label className="field">
      <span>{props.label}</span>
      <input type="number" value={props.value} min={props.min} max={props.max} step={props.step ?? 1} onChange={(e) => props.onChange(Number(e.target.value))} />
      {props.hint && <small className="muted">{props.hint}</small>}
    </label>
  );
}

export function Select(props: { label: string; value: string; onChange: (v: string) => void; options: { value: string; label: string }[]; hint?: ReactNode }) {
  return (
    <label className="field">
      <span>{props.label}</span>
      <select value={props.value} onChange={(e) => props.onChange(e.target.value)}>
        {props.options.map((o) => (
          <option key={o.value} value={o.value}>{o.label}</option>
        ))}
      </select>
      {props.hint && <small className="muted">{props.hint}</small>}
    </label>
  );
}

export function Check(props: { label: string; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="check">
      <input type="checkbox" checked={props.value} onChange={(e) => props.onChange(e.target.checked)} />
      {props.label}
    </label>
  );
}

export function Area(props: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <label className="field">
      <span>{props.label}</span>
      <textarea value={props.value} onChange={(e) => props.onChange(e.target.value)} />
    </label>
  );
}

/**
 * A list edited as text: comma-separated on one line, or one item per line.
 * Keeps what the operator is typing (a trailing comma, a blank line) until
 * the list itself changes from outside.
 */
export function ListField(props: {
  label: string;
  value: string[];
  onChange: (v: string[]) => void;
  lines?: boolean;
  placeholder?: string;
  hint?: ReactNode;
}) {
  const sep = props.lines ? "\n" : ",";
  const join = (v: string[]) => v.join(props.lines ? "\n" : ", ");
  const parse = (t: string) => t.split(sep).map((x) => x.trim()).filter(Boolean);
  const [text, setText] = useState(() => join(props.value));
  const last = useRef(props.value);
  useEffect(() => {
    // Only reset the text when the list changed from somewhere else.
    if (JSON.stringify(props.value) !== JSON.stringify(last.current)) {
      last.current = props.value;
      setText(join(props.value));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.value]);
  const change = (t: string) => {
    setText(t);
    const next = parse(t);
    last.current = next;
    props.onChange(next);
  };
  return (
    <label className="field">
      <span>{props.label}</span>
      {props.lines ? (
        <textarea value={text} placeholder={props.placeholder} rows={4} onChange={(e) => change(e.target.value)} />
      ) : (
        <input type="text" value={text} placeholder={props.placeholder} onChange={(e) => change(e.target.value)} />
      )}
      {props.hint && <small className="muted">{props.hint}</small>}
    </label>
  );
}
