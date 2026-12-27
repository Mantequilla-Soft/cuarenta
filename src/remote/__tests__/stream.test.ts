import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';
import { openXhrStream } from '../stream';

class FakeXhr {
  static last: FakeXhr;
  status = 0;
  responseText = '';
  headers: Record<string, string> = {};
  aborted = false;
  onprogress = () => {};
  onload = () => {};
  onerror = () => {};
  constructor() {
    FakeXhr.last = this;
  }
  open() {}
  send() {}
  setRequestHeader(k: string, v: string) {
    this.headers[k] = v;
  }
  abort() {
    this.aborted = true;
  }
  receive(text: string) {
    this.status = 200;
    this.responseText += text;
    this.onprogress();
  }
}

const real = globalThis.XMLHttpRequest;
const log: string[] = [];
const open = () =>
  openXhrStream({
    url: 'https://x.test/s',
    token: 't1',
    onOpen: () => log.push('open'),
    onEvent: () => log.push('event'),
    onClose: (s) => log.push(`close ${s}`),
  });

beforeEach(() => {
  jest.useFakeTimers();
  log.length = 0;
  (globalThis as any).XMLHttpRequest = FakeXhr;
});
afterEach(() => {
  jest.useRealTimers();
  globalThis.XMLHttpRequest = real;
});

describe('openXhrStream', () => {
  it('reports events as they arrive, whole or in pieces, and skips comments', () => {
    open();
    const x = FakeXhr.last;
    expect(x.headers.authorization).toBe('Bearer t1');
    x.receive(': connected\n\n');
    expect(log).toEqual(['open']);
    x.receive('data: cha');
    expect(log).toEqual(['open']);
    x.receive('nged\n\n: still here\n\ndata: changed\n\n');
    expect(log).toEqual(['open', 'event', 'event']);
  });

  it('a refusal is a close with its status, never an open', () => {
    open();
    const x = FakeXhr.last;
    x.status = 404;
    x.responseText = '{"error":"not_found"}';
    x.onprogress();
    x.onload();
    expect(log).toEqual(['close 404']);
  });

  it('silence counts as a lost connection; any traffic postpones it', () => {
    open();
    const x = FakeXhr.last;
    x.receive(': connected\n\n');
    jest.advanceTimersByTime(40_000);
    x.receive(': still here\n\n');
    jest.advanceTimersByTime(40_000);
    expect(log).toEqual(['open']);
    jest.advanceTimersByTime(10_000);
    expect(log).toEqual(['open', 'close 0']);
    expect(x.aborted).toBe(true);
  });

  it('closing it ourselves reports nothing', () => {
    const close = open();
    close();
    FakeXhr.last.onerror();
    jest.advanceTimersByTime(60_000);
    expect(log).toEqual([]);
    expect(FakeXhr.last.aborted).toBe(true);
  });
});
