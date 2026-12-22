/** Only a server notice or a fresh subscription triggers a read. Ignore heartbeats. */
export function meetingSignals() {
  const decoder = new TextDecoder();
  let pending = "";
  return (chunk: Uint8Array): boolean => {
    pending += decoder.decode(chunk, { stream: true });
    const frames = pending.split(/\r?\n\r?\n/);
    pending = frames.pop() ?? "";
    if (pending.length > 4096) throw Error("Invalid meeting event");
    return frames.some((frame) => /^data: (?:change|refresh)\r?$/m.test(frame));
  };
}
