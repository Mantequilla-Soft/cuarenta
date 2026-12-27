/** Opens a server-sent event stream; returns a function that closes it. */
export type OpenStream = (opts: {
  url: string;
  token: string;
  /** The server accepted: events will follow. */
  onOpen: () => void;
  onEvent: () => void;
  /** Closed by the server or the network (never by us). `status` is 0 if it never answered. */
  onClose: (status: number) => void;
}) => () => void;

/** The server sends something every 20 s; a longer silence means the connection is dead. */
const SILENCE_MS = 50_000;

/**
 * Server-sent events over XMLHttpRequest: React Native's `fetch` cannot read a response as it
 * arrives, and `EventSource` does not exist there (nor could it send the token).
 */
export const openXhrStream: OpenStream = ({
  url,
  token,
  onOpen,
  onEvent,
  onClose,
}) => {
  const xhr = new XMLHttpRequest();
  let over = false;
  let opened = false;
  let read = 0;
  let silence: ReturnType<typeof setTimeout>;

  const end = (status: number | null) => {
    if (over) return;
    over = true;
    clearTimeout(silence);
    xhr.abort();
    if (status !== null) onClose(status);
  };
  const heard = () => {
    clearTimeout(silence);
    silence = setTimeout(() => end(0), SILENCE_MS);
  };
  const receive = () => {
    if (over || xhr.status !== 200) return;
    heard();
    if (!opened) {
      opened = true;
      onOpen();
    }
    // Events end with a blank line; lines starting with ":" only keep the connection alive.
    const text = xhr.responseText;
    for (;;) {
      const stop = text.indexOf('\n\n', read);
      if (stop < 0 || over) return;
      const block = text.slice(read, stop);
      read = stop + 2;
      if (/^data:/m.test(block)) onEvent();
    }
  };

  xhr.onprogress = receive;
  xhr.onload = () => {
    receive();
    end(xhr.status);
  };
  xhr.onerror = () => end(0);
  xhr.open('GET', url);
  xhr.setRequestHeader('authorization', `Bearer ${token}`);
  xhr.setRequestHeader('accept', 'text/event-stream');
  heard();
  xhr.send();
  return () => end(null);
};
