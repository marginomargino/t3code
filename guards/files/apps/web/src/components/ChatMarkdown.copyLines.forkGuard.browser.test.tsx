// fork guard: fork/54-copy-line-no-newlines
import { expect, it } from "vite-plus/test";
import { render } from "../../test/render";
import ChatMarkdown from "./ChatMarkdown";

it("copies a Markdown line break as one newline", async () => {
  await using screen = await render(
    <ChatMarkdown text={"First copied line\nSecond copied line"} cwd="/workspace" lineBreaks />,
  );
  const paragraph = screen.getByText(/First copied line\s+Second copied line/);
  await expect.element(paragraph).toBeVisible();
  const selection = window.getSelection()!;
  const range = document.createRange();
  range.selectNodeContents(paragraph.element());
  selection.removeAllRanges();
  selection.addRange(range);
  const clipboardData = new DataTransfer();
  try {
    paragraph
      .element()
      .dispatchEvent(
        new ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData }),
      );
    expect(clipboardData.getData("text/plain")).toBe("First copied line\nSecond copied line");
  } finally {
    selection.removeAllRanges();
  }
});
