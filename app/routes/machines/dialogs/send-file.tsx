import { useEffect, useRef, useState } from "react";

import Button from "~/components/button";
import Dialog, { DialogPanel } from "~/components/dialog";
import Text from "~/components/text";
import Title from "~/components/title";
import { deviceRequest } from "~/lib/devices";
import type { Machine } from "~/types";

interface SendFileProps {
  machine: Machine;
  isOpen: boolean;
  setIsOpen: (isOpen: boolean) => void;
}

type Phase =
  | { state: "checking" }
  | { state: "blocked"; reason: string }
  | { state: "choose"; error?: string }
  | { state: "sending"; percent: number }
  | { state: "sent"; name: string };

interface Target {
  accepts: boolean;
  maxBytes: number;
}

export default function SendFile({ machine, isOpen, setIsOpen }: SendFileProps) {
  const [phase, setPhase] = useState<Phase>({ state: "checking" });
  const [file, setFile] = useState<File | null>(null);
  const maxBytes = useRef(0);
  const upload = useRef<XMLHttpRequest | null>(null);

  useEffect(() => {
    let stale = false;
    void deviceRequest<Target>(machine.id, "file", undefined, "GET").then((result) => {
      if (stale) return;
      if (!result.ok) {
        setPhase({ state: "blocked", reason: result.error });
      } else if (!result.data.accepts) {
        setPhase({
          state: "blocked",
          reason:
            "Taildrop only works between devices of the same owner, and this one does not take files from Headplane's agent.",
        });
      } else {
        maxBytes.current = result.data.maxBytes;
        setPhase({ state: "choose" });
      }
    });
    return () => {
      stale = true;
      upload.current?.abort();
    };
  }, [machine.id]);

  function send() {
    if (!file) return;
    if (file.size > maxBytes.current) {
      setPhase({ state: "choose", error: "Files can be 2 GB at most." });
      return;
    }
    // XMLHttpRequest, because fetch cannot report upload progress.
    const xhr = new XMLHttpRequest();
    upload.current = xhr;
    setPhase({ state: "sending", percent: 0 });
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) {
        setPhase({ state: "sending", percent: Math.floor((event.loaded / event.total) * 100) });
      }
    };
    xhr.onload = () => {
      upload.current = null;
      if (xhr.status === 200) {
        setPhase({ state: "sent", name: file.name });
        return;
      }
      let error = "The file could not be sent.";
      try {
        error = (JSON.parse(xhr.responseText) as { error?: string }).error ?? error;
      } catch {
        // Not ours: a proxy in front of Headplane answered.
      }
      setPhase({ state: "choose", error });
    };
    xhr.onerror = () => {
      upload.current = null;
      setPhase({ state: "choose", error: "The connection broke. Try again." });
    };
    xhr.onabort = () => {
      upload.current = null;
    };
    xhr.open(
      "PUT",
      `${__PREFIX__}/api/v1/devices/${encodeURIComponent(machine.id)}/file?name=${encodeURIComponent(file.name)}`,
    );
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    xhr.send(file);
  }

  return (
    <Dialog isOpen={isOpen} onOpenChange={setIsOpen}>
      <DialogPanel hideFooter>
        <Title>Send a file to {machine.givenName}</Title>
        {phase.state === "checking" ? <Text>Asking the device…</Text> : undefined}
        {phase.state === "blocked" ? <Text>{phase.reason}</Text> : undefined}
        {phase.state === "choose" ? (
          <>
            <Text>
              It arrives through Taildrop. The file passes through Headplane and is not kept there.
            </Text>
            <input
              aria-label="File to send"
              className="w-full text-sm file:mr-3 file:rounded-md file:border-0 file:bg-mist-100 file:px-3 file:py-2 file:text-sm file:font-medium dark:file:bg-mist-800"
              onChange={(event) => setFile(event.target.files?.[0] ?? null)}
              type="file"
            />
            {phase.error ? (
              <div className="text-sm break-words">
                <p className="text-red-600 dark:text-red-400" role="alert">
                  {phase.error}
                </p>
                {file ? <p>Selected: {file.name}</p> : undefined}
              </div>
            ) : undefined}
          </>
        ) : undefined}
        {phase.state === "sending" ? (
          <div>
            <p className="mb-2 truncate text-sm">{file?.name}</p>
            <progress aria-label="Upload" className="h-2 w-full" max={100} value={phase.percent} />
            <p className="mt-1 text-sm" aria-live="polite">
              {phase.percent < 100 ? `${phase.percent}%` : "Waiting for the device to finish…"}
            </p>
          </div>
        ) : undefined}
        {phase.state === "sent" ? (
          <p role="status">
            {machine.givenName} has received {phase.name}.
          </p>
        ) : undefined}
        <div className="mt-2 flex justify-end gap-3">
          <Button onClick={() => setIsOpen(false)}>
            {phase.state === "choose" || phase.state === "sending" ? "Cancel" : "Close"}
          </Button>
          {phase.state === "choose" ? (
            <Button disabled={!file} onClick={send} variant="heavy">
              Send
            </Button>
          ) : undefined}
        </div>
      </DialogPanel>
    </Dialog>
  );
}
