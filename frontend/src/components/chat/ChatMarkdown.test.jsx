import { describe, expect, test } from "vitest";
import { render, screen, within } from "@testing-library/react";
import ChatMarkdown from "./ChatMarkdown";

describe("Phase 8.8 — safe AI Markdown presentation", () => {
  test("formats the real inventory-style answer as a bulleted list", () => {
    render(
      <ChatMarkdown content={"Here is the summary:\n\n* **Active Medicines:** 5\n* **Total Available Units:** 137"} />,
    );
    const list = screen.getByRole("list");
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    expect(screen.getByText("Active Medicines:").tagName).toBe("STRONG");
    expect(list).toHaveTextContent("137");
  });

  test("renders headings, emphasis, and strikethrough without HTML injection", () => {
    const { container } = render(
      <ChatMarkdown content={"# Inventory report\n\n*Important* and ~~expired~~"} />,
    );
    expect(screen.getByRole("heading", { name: "Inventory report" })).toBeInTheDocument();
    expect(container.querySelector("em")).toHaveTextContent("Important");
    expect(container.querySelector("del")).toHaveTextContent("expired");
  });

  test("renders a GFM table inside a horizontally scrollable container", () => {
    render(<ChatMarkdown content={"| Medicine | Units |\n| --- | ---: |\n| A | 5 |"} />);
    const table = screen.getByRole("table");
    expect(within(table).getByRole("columnheader", { name: "Medicine" })).toBeInTheDocument();
    expect(within(table).getByRole("cell", { name: "5" })).toBeInTheDocument();
    expect(table.closest('[aria-label="Scrollable data table"]')).toHaveAttribute("tabIndex", "0");
  });

  test("renders fenced code as text and does not execute it", () => {
    const content = "```js\nconst total = 137;\n```";
    const { container } = render(<ChatMarkdown content={content} />);
    expect(container.querySelector("pre code")).toHaveTextContent("const total = 137;");
    expect(container.querySelector("script")).not.toBeInTheDocument();
  });

  test("allows HTTPS links only and protects the browser tab", () => {
    render(<ChatMarkdown content="[Reference](https://example.org/medicine)" />);
    const link = screen.getByRole("link", { name: "Reference" });
    expect(link).toHaveAttribute("href", "https://example.org/medicine");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", expect.stringContaining("noopener"));
    expect(link).toHaveAttribute("rel", expect.stringContaining("noreferrer"));
  });

  test("never creates a javascript-protocol link", () => {
    const { container } = render(<ChatMarkdown content="[unsafe](javascript:alert(1))" />);
    expect(screen.queryByRole("link", { name: "unsafe" })).not.toBeInTheDocument();
    expect(container.querySelector("a[href^='javascript:']")).toBeNull();
    expect(screen.getByText("unsafe")).toBeInTheDocument();
  });

  test("never embeds remote images from a model response", () => {
    const { container } = render(<ChatMarkdown content="![Tracking pixel](https://tracker.example/pixel.png)" />);
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByText("[Image omitted: Tracking pixel]")).toBeInTheDocument();
  });

  test("never mounts script or event-handler HTML from a model response", () => {
    const { container } = render(
      <ChatMarkdown content={'<img src=x onerror="alert(1)">\n\n<script>alert(1)</script>'} />,
    );
    expect(container.querySelector("script, img")).toBeNull();
  });

  test("handles missing and non-string content safely", () => {
    const { container, rerender } = render(<ChatMarkdown />);
    expect(container.querySelector("script")).toBeNull();
    rerender(<ChatMarkdown content={null} />);
    expect(container).toHaveTextContent("");
    rerender(<ChatMarkdown content={{ html: "not-text" }} />);
    expect(container).not.toHaveTextContent("not-text");
  });
});
