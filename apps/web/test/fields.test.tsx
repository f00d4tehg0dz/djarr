import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { ListField } from "../src/components/fields";

function Harness({ lines, initial }: { lines?: boolean; initial: string[] }) {
  const [v, setV] = useState(initial);
  return (
    <>
      <ListField label="Items" lines={lines} value={v} onChange={setV} />
      <output>{JSON.stringify(v)}</output>
      <button onClick={() => setV(["reset"])}>reset</button>
    </>
  );
}

describe("list fields", () => {
  it("lets you type commas and spaces as you go", async () => {
    render(<Harness initial={[]} />);
    await userEvent.type(screen.getByLabelText("Items"), "jazz, lo-fi ,  soul,");
    expect(screen.getByLabelText("Items")).toHaveValue("jazz, lo-fi ,  soul,");
    expect(screen.getByRole("status")).toHaveTextContent('["jazz","lo-fi","soul"]');
  });

  it("takes one item per line, blank lines included while typing", async () => {
    render(<Harness lines initial={["https://a.test/rss"]} />);
    await userEvent.type(screen.getByLabelText("Items"), "{enter}{enter}https://b.test/rss");
    expect(screen.getByRole("status")).toHaveTextContent('["https://a.test/rss","https://b.test/rss"]');
  });

  it("shows a list that changed elsewhere", async () => {
    render(<Harness initial={["a", "b"]} />);
    expect(screen.getByLabelText("Items")).toHaveValue("a, b");
    await userEvent.click(screen.getByRole("button", { name: "reset" }));
    expect(screen.getByLabelText("Items")).toHaveValue("reset");
  });
});
