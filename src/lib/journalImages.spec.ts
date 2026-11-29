import { describe, expect, it } from "vitest";
import { imageUrls, insertBlock, placeholder, replaceOnce } from "./journalImages";

describe("journal images", () => {
  it("makes a placeholder without brackets in the label", () => {
    expect(placeholder("a [b].jpg #1")).toBe("![Uploading a b.jpg #1…]()");
  });

  it("inserts a block into empty text", () => {
    expect(insertBlock("", 0, 0, "X")).toEqual({ text: "X\n\n", cursor: 3 });
  });

  it("inserts a block as its own paragraph in the middle of a line", () => {
    expect(insertBlock("one two", 3, 4, "X")).toEqual({ text: "one\n\nX\n\ntwo", cursor: 8 });
  });

  it("does not add blank lines that are already there", () => {
    expect(insertBlock("one\n\ntwo", 5, 5, "X")).toEqual({ text: "one\n\nX\n\ntwo", cursor: 8 });
    expect(insertBlock("one\n", 4, 4, "X")).toEqual({ text: "one\n\nX\n\n", cursor: 8 });
  });

  it("replaces the first match and reports the shift", () => {
    expect(replaceOnce("a PH b PH", "PH", "long")).toEqual({
      text: "a long b PH",
      index: 2,
      delta: 2,
    });
    expect(replaceOnce("a b", "PH", "x")).toBeNull();
  });

  it("finds image URLs", () => {
    const text = [
      "![](https://img.example/a.jpg)",
      '![alt](https://img.example/b.png "Title")',
      "![x](<https://img.example/c.webp>)",
      "![Uploading d.jpg…]()",
      "![](relative.jpg)",
      "![](https://img.example/a.jpg)",
    ].join("\n");
    expect(imageUrls(text)).toEqual([
      "https://img.example/a.jpg",
      "https://img.example/b.png",
      "https://img.example/c.webp",
    ]);
  });
});
