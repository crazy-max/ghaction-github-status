import {afterEach, describe, expect, it, vi, test} from 'vitest';
import {IncomingMessage} from 'node:http';
import {Socket} from 'node:net';
import * as fs from 'fs';
import * as path from 'path';
import {HttpClient, HttpClientResponse} from '@actions/http-client';

import * as githubstatus from '../src/githubstatus.js';
import {Page, Status} from '../src/status.js';
import {Summary} from '../src/summary.js';

describe('githubstatus', () => {
  it('returns GitHub Status (status)', async () => {
    const status = await githubstatus.status();
    expect(status?.indicator).not.toEqual('');
  });
  it('returns GitHub Status (summary)', async () => {
    const summary = await githubstatus.summary();
    expect(summary?.status.indicator).not.toEqual('');
    expect(summary?.components?.length).toBeGreaterThan(0);
  });
});

describe('status', () => {
  test.each([
    [
      'data-status.json',
      {
        description: 'Minor Service Outage',
        indicator: 'minor'
      } as Status,
      {
        id: 'kctbh9vrtdwd',
        name: 'GitHub',
        url: 'https://www.githubstatus.com',
        time_zone: 'Etc/UTC',
        updated_at: '2020-05-22T20:50:20.457Z'
      } as Page
    ],
    [
      'data-status-2.json',
      {
        description: 'Service Under Maintenance',
        indicator: 'maintenance'
      } as Status,
      {
        id: 'kctbh9vrtdwd',
        name: 'GitHub',
        url: 'https://www.githubstatus.com',
        time_zone: 'Etc/UTC',
        updated_at: '2020-12-17T00:54:37.709Z'
      } as Page
    ]
  ])('given %p', async (file, expStatus, expPage) => {
    vi.spyOn(githubstatus, 'status').mockImplementation((): Promise<Status> => {
      return <Promise<Status>>(JSON.parse(
        fs.readFileSync(path.join(__dirname, 'fixtures', file), {
          encoding: 'utf8',
          flag: 'r'
        })
      ) as unknown);
    });
    const status = await githubstatus.status();
    expect(status?.status).toEqual(expStatus);
    expect(status?.page).toEqual(expPage);
  });
});

describe('summary', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function response(statusCode: number, body: string) {
    const message = new IncomingMessage(new Socket());
    message.statusCode = statusCode;
    message.push(body);
    message.push(null);
    return new HttpClientResponse(message);
  }

  it('recovers after a transient gateway failure', async () => {
    const data = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'data-summary.json'), 'utf8'));
    vi.useFakeTimers();
    const request = vi
      .spyOn(HttpClient.prototype, 'requestRaw')
      .mockResolvedValueOnce(response(502, ''))
      .mockResolvedValueOnce(response(200, JSON.stringify(data)));
    const result = githubstatus.summary();
    await vi.advanceTimersByTimeAsync(999);
    expect(request).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toEqual(data);
    expect(request).toHaveBeenCalledTimes(2);
  });

  test.each([
    [405, 1, 'GitHub Status API request to summary.json failed (HTTP 405).'],
    [200, 1, 'GitHub Status API returned invalid JSON for summary.json (HTTP 200).'],
    [503, 3, 'GitHub Status API request to summary.json failed (HTTP 503).']
  ] as const)('reports HTTP %i without logging the response body', async (code, attempts, message) => {
    vi.useFakeTimers();
    const request = vi.spyOn(HttpClient.prototype, 'requestRaw').mockImplementation(async () => response(code, '<html>Human Verification</html>'));
    const result = githubstatus.summary().catch(error => error);
    await vi.advanceTimersByTimeAsync(2999);
    expect(request).toHaveBeenCalledTimes(Math.min(2, attempts));
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toHaveProperty('message', message);
    expect(request).toHaveBeenCalledTimes(attempts);
  });

  it('respects a server-requested retry delay', async () => {
    const unavailable = response(503, '');
    unavailable.message.headers['retry-after'] = '60';
    const request = vi.spyOn(HttpClient.prototype, 'requestRaw').mockResolvedValue(unavailable);
    await expect(githubstatus.summary()).rejects.toThrow('HTTP 503');
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('preserves network diagnostics', async () => {
    const error = new Error('socket hang up');
    vi.spyOn(HttpClient.prototype, 'requestRaw').mockRejectedValue(error);
    await expect(githubstatus.summary()).rejects.toBe(error);
  });

  test.each([['data-summary.json'], ['data-summary-2.json']])('given %p', async file => {
    vi.spyOn(githubstatus, 'summary').mockImplementation((): Promise<Summary> => {
      return <Promise<Summary>>(JSON.parse(
        fs.readFileSync(path.join(__dirname, 'fixtures', file), {
          encoding: 'utf8',
          flag: 'r'
        })
      ) as unknown);
    });
    const summary = await githubstatus.summary();
    expect(summary?.status.indicator).not.toEqual('');
    expect(summary?.components?.length).toBeGreaterThan(0);
  });
});
