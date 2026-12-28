import { Button, cn } from "@wealthfolio/ui";
import { useRef, useState } from "react";

export function DropZone({ disabled, onFiles }: { disabled: boolean; onFiles: (files: File[]) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const accept = (list: FileList | null) => {
    const files = [...(list ?? [])];
    if (files.length && !disabled) onFiles(files);
  };
  return (
    <div
      className={cn("rounded-lg border border-dashed p-8 text-center", over && "border-primary bg-muted")}
      onDragOver={(e) => { e.preventDefault(); setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); setOver(false); accept(e.dataTransfer.files); }}
    >
      <p className="font-medium">Drop your NDEX PDF reports here</p>
      <p className="text-muted-foreground mb-4 mt-1 text-sm">
        Add the activity and position reports together for a full reconciliation. Files are read on this computer.
      </p>
      <Button variant="outline" disabled={disabled} onClick={() => input.current?.click()}>Choose files</Button>
      <input
        ref={input} type="file" accept="application/pdf,.pdf" multiple className="hidden" aria-label="NDEX PDF reports"
        onChange={(e) => { accept(e.target.files); e.target.value = ""; }}
      />
    </div>
  );
}
