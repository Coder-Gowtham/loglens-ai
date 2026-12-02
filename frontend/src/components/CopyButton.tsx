import { useState } from "react";
import { useToast } from "../context/toast";

type CopyButtonProps = {
  text: string;
  label?: string;
  copiedMessage?: string;
};

export function CopyButton({ text, label = "Copy", copiedMessage = "Copied to clipboard" }: CopyButtonProps) {
  const { notify } = useToast();
  const [copied, setCopied] = useState(false);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      notify(copiedMessage, "info");
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      notify("Couldn't copy. Select the text and copy it manually.", "error");
    }
  }

  return (
    <button type="button" className="button button-quiet button-small" onClick={handleCopy}>
      {copied ? "Copied" : label}
    </button>
  );
}
