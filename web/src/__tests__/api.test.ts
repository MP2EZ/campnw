import { describe, test, expect, beforeEach, vi } from 'vitest'

// Mock supabase before importing api
vi.mock('../lib/supabase', () => ({
  supabase: {
    auth: {
      getSession: vi.fn().mockResolvedValue({
        data: { session: null },
        error: null,
      }),
    },
  },
}))

import {
  searchCampsitesStream,
  STREAM_IDLE_MS,
  getWatches,
  createWatch,
  deleteWatch,
  toggleWatch,
  getMe,
  updateProfile,
  deleteAccount,
  exportData,
  saveSearchHistory,
  type SearchParams,
  type CreateWatchParams,
  type WatchData,
  type UserData,
} from '../api'

// Mock global fetch
const mockFetch = vi.fn()
globalThis.fetch = mockFetch

beforeEach(() => {
  mockFetch.mockReset()
})

describe('API: Search coverage', () => {
  test('searchCampsitesStream forwards the coverage frame', async () => {
    const frames = [
      'data: {"type":"coverage","campgrounds_matched":46,"campgrounds_checked":20}\n\n',
      'data: [DONE]\n\n',
    ].join('')
    mockFetch.mockResolvedValueOnce({
      ok: true,
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(frames))
          controller.close()
        },
      }),
    })

    const onCoverage = vi.fn()
    await searchCampsitesStream(
      { start_date: '2026-06-01', end_date: '2026-06-30' },
      vi.fn(), vi.fn(), vi.fn(),
      undefined, undefined, undefined, undefined, undefined, undefined,
      onCoverage,
    )

    expect(onCoverage).toHaveBeenCalledWith(46, 20)
  })
})

describe('API: Search unavailable campgrounds', () => {
  test('an unavailable frame reaches onUnavailable, not onResult', async () => {
    const frames = [
      'data: {"type":"unavailable","result":{"facility_id":"9","name":"Kachess","windows":[]}}\n\n',
      'data: [DONE]\n\n',
    ].join('')
    mockFetch.mockResolvedValueOnce({
      ok: true,
      body: new ReadableStream({
        start(c) { c.enqueue(new TextEncoder().encode(frames)); c.close() },
      }),
    })
    const onResult = vi.fn()
    const onUnavailable = vi.fn()
    await searchCampsitesStream(
      { start_date: '2026-06-01', end_date: '2026-06-30' }, onResult, vi.fn(), vi.fn(),
      undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
      onUnavailable,
    )
    expect(onResult).not.toHaveBeenCalled()
    expect(onUnavailable).toHaveBeenCalledWith(expect.objectContaining({ name: 'Kachess' }))
  })
})

describe('API: Search stream always settles', () => {
  const run = (body: ReadableStream) => {
    mockFetch.mockResolvedValueOnce({ ok: true, body })
    const onDone = vi.fn()
    const onError = vi.fn()
    const p = searchCampsitesStream(
      { start_date: '2026-06-01', end_date: '2026-06-30' }, vi.fn(), onDone, onError,
    )
    return { p, onDone, onError }
  }

  test('a stream that closes without [DONE] is an error, not a finished search', async () => {
    const { p, onDone, onError } = run(new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode('data: {"type":"progress","checked":1,"total":9}\n\n'))
        c.close()
      },
    }))
    await p
    expect(onDone).not.toHaveBeenCalled()
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({
      message: expect.stringMatching(/cut off/),
    }))
  })

  test('a stream that goes quiet is abandoned with an error', async () => {
    vi.useFakeTimers()
    try {
      const { p, onDone, onError } = run(new ReadableStream({ start() { /* never sends */ } }))
      await vi.advanceTimersByTimeAsync(STREAM_IDLE_MS - 1)
      expect(onError).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      await p
      expect(onDone).not.toHaveBeenCalled()
      expect(onError).toHaveBeenCalledWith(expect.objectContaining({
        message: expect.stringMatching(/stopped responding/),
      }))
    } finally {
      vi.useRealTimers()
    }
  })

  test('each frame resets the quiet timer', async () => {
    vi.useFakeTimers()
    try {
      let ctl!: ReadableStreamDefaultController
      const { p, onDone, onError } = run(new ReadableStream({ start(c) { ctl = c } }))
      await vi.advanceTimersByTimeAsync(STREAM_IDLE_MS - 10)
      ctl.enqueue(new TextEncoder().encode('data: {"type":"progress","checked":1,"total":9}\n\n'))
      await vi.advanceTimersByTimeAsync(STREAM_IDLE_MS - 10)
      ctl.enqueue(new TextEncoder().encode('data: [DONE]\n\n'))
      await p
      expect(onError).not.toHaveBeenCalled()
      expect(onDone).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('API: Search', () => {
  test('searchCampsitesStream includes optional parameters in URL', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('data: [DONE]\n\n'))
          controller.close()
        },
      }),
    })

    const params: SearchParams = {
      start_date: '2026-06-01',
      end_date: '2026-06-30',
      state: 'WA',
      nights: 2,
      days_of_week: '4,5,6',
      tags: 'lakeside',
      name: 'rainier',
      source: 'recgov',
      from_location: 'seattle',
      max_drive: 180,
      mode: 'find',
      no_groups: true,
      include_fcfs: true,
      limit: 50,
    }
    await searchCampsitesStream(params, vi.fn(), vi.fn(), vi.fn())

    const [url] = mockFetch.mock.calls[0]
    expect(url).toContain('state=WA')
    expect(url).toContain('nights=2')
    expect(url).toContain('days_of_week=4%2C5%2C6')
    expect(url).toContain('tags=lakeside')
    expect(url).toContain('name=rainier')
    expect(url).toContain('source=recgov')
    expect(url).toContain('from=seattle')
    expect(url).toContain('max_drive=180')
    expect(url).toContain('mode=find')
    expect(url).toContain('no_groups=true')
    expect(url).toContain('include_fcfs=true')
    expect(url).toContain('limit=50')
  })
})

describe('API: Watches', () => {
  test('getWatches returns parsed array with credentials', async () => {
    const mockWatch: WatchData = {
      id: 1,
      facility_id: '232465',
      name: 'Ohanapecosh',
      start_date: '2026-06-01',
      end_date: '2026-06-30',
      min_nights: 2,
      days_of_week: [4, 5, 6],
      notify_topic: 'my-campsites',
      enabled: true,
      created_at: '2026-03-22T10:00:00Z',
    }
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => [mockWatch],
    })

    const result = await getWatches()

    expect(result).toEqual([mockWatch])
    const [, opts] = mockFetch.mock.calls[0]
    expect(opts.credentials).toBe('include')
  })

  test('getWatches throws on non-ok response', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false, status: 403,
      json: async () => ({}),
    })

    await expect(getWatches()).rejects.toThrow(
      'Request failed: 403'
    )
  })

  test('createWatch sends correct POST body with content-type', async () => {
    const mockResponse: WatchData = {
      id: 1,
      facility_id: '232465',
      name: 'Ohanapecosh',
      start_date: '2026-06-01',
      end_date: '2026-06-30',
      min_nights: 2,
      days_of_week: [4, 5, 6],
      notify_topic: '',
      enabled: true,
      created_at: '2026-03-22T10:00:00Z',
    }
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => mockResponse,
    })

    const params: CreateWatchParams = {
      facility_id: '232465',
      name: 'Ohanapecosh',
      start_date: '2026-06-01',
      end_date: '2026-06-30',
      min_nights: 2,
      days_of_week: [4, 5, 6],
    }
    const result = await createWatch(params)

    expect(result).toEqual(mockResponse)
    const [url, opts] = mockFetch.mock.calls[0]
    expect(url).toContain('/api/watches')
    expect(opts.method).toBe('POST')
    expect(opts.headers['Content-Type']).toBe('application/json')
    expect(opts.credentials).toBe('include')
    expect(JSON.parse(opts.body)).toEqual(params)
  })

  test('createWatch throws on non-ok response', async () => {
    mockFetch.mockResolvedValueOnce({ ok: false, status: 500 })

    await expect(
      createWatch({
        facility_id: '232465',
        start_date: '2026-06-01',
        end_date: '2026-06-30',
      })
    ).rejects.toThrow('Failed to create watch: 500')
  })

  test('deleteWatch calls correct URL with DELETE method', async () => {
    mockFetch.mockResolvedValueOnce({ ok: true, json: async () => ({ ok: true }) })

    await deleteWatch(1)

    const [url, opts] = mockFetch.mock.calls[0]
    expect(url).toContain('/api/watches/1')
    expect(opts.method).toBe('DELETE')
    expect(opts.credentials).toBe('include')
  })

  test('toggleWatch calls PATCH method and returns enabled status', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ ok: true, enabled: false }),
    })

    const result = await toggleWatch(1)

    expect(result).toEqual({ enabled: false })
    const [url, opts] = mockFetch.mock.calls[0]
    expect(url).toContain('/api/watches/1/toggle')
    expect(opts.method).toBe('PATCH')
    expect(opts.credentials).toBe('include')
  })

  // The server answers a miss with HTTP 200 {"ok": false} (routes/watches.py
  // delete_watch / toggle_watch): that is a failure, not a delete or a pause.
  test('deleteWatch throws when the server says ok: false', async () => {
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ ok: false, error: 'Not found' }) })
    await expect(deleteWatch(999)).rejects.toThrow('Not found')
  })

  test('deleteWatch throws on a non-ok response', async () => {
    mockFetch.mockResolvedValueOnce({ ok: false, status: 500, json: async () => ({}) })
    await expect(deleteWatch(1)).rejects.toThrow('Failed to delete watch: 500')
  })

  test('toggleWatch throws when the server says ok: false', async () => {
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ ok: false, error: 'Not found' }) })
    await expect(toggleWatch(999)).rejects.toThrow('Not found')
  })

  test('toggleWatch throws on non-ok response', async () => {
    mockFetch.mockResolvedValueOnce({ ok: false, status: 404 })

    await expect(toggleWatch(999)).rejects.toThrow(
      'Failed to toggle watch: 404'
    )
  })
})

describe('API: Auth', () => {
  test('getMe returns user data on 200 response', async () => {
    const mockUser: UserData = {
      id: 1,
      email: 'user@example.com',
      display_name: 'User',
      home_base: 'seattle',
      default_state: 'WA',
      default_nights: 2,
      default_from: 'seattle',
    }
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ user: mockUser }),
    })

    const result = await getMe()

    expect(result).toEqual(mockUser)
    const [url, opts] = mockFetch.mock.calls[0]
    expect(url).toContain('/api/auth/me')
    expect(opts.credentials).toBe('include')
  })

  test('getMe returns null on 401 response', async () => {
    mockFetch.mockResolvedValueOnce({ ok: false, status: 401 })

    const result = await getMe()

    expect(result).toBeNull()
  })

  // Item 19: a deploy's 5xx or a 429 isn't a sign-out.
  test('getMe throws on a server error instead of reporting signed out', async () => {
    mockFetch.mockResolvedValueOnce({ ok: false, status: 500 })
    await expect(getMe()).rejects.toThrow('Request failed: 500')
  })

  test('getMe returns null when signed out (401)', async () => {
    mockFetch.mockResolvedValueOnce({ ok: false, status: 401 })
    expect(await getMe()).toBeNull()
  })

  test.each([403, 404, 429])('getMe throws on %i, not a sign-out', async (status) => {
    mockFetch.mockResolvedValueOnce({ ok: false, status })
    await expect(getMe()).rejects.toThrow()
  })

  test('updateProfile sends PATCH request with updates', async () => {
    const mockUser: UserData = {
      id: 1,
      email: 'user@example.com',
      display_name: 'Updated User',
      home_base: 'portland',
      default_state: 'OR',
      default_nights: 3,
      default_from: 'portland',
    }
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ user: mockUser }),
    })

    const result = await updateProfile({
      display_name: 'Updated User',
      home_base: 'portland',
    })

    expect(result).toEqual(mockUser)
    const [url, opts] = mockFetch.mock.calls[0]
    expect(url).toContain('/api/auth/me')
    expect(opts.method).toBe('PATCH')
    const body = JSON.parse(opts.body)
    expect(body.display_name).toBe('Updated User')
    expect(body.home_base).toBe('portland')
  })

  test('updateProfile throws on non-ok response', async () => {
    mockFetch.mockResolvedValueOnce({ ok: false, status: 400 })

    await expect(
      updateProfile({ display_name: 'Test' })
    ).rejects.toThrow('Update failed: 400')
  })

  test('deleteAccount calls DELETE endpoint', async () => {
    mockFetch.mockResolvedValueOnce({ ok: true })

    await deleteAccount()

    const [url, opts] = mockFetch.mock.calls[0]
    expect(url).toContain('/api/auth/me')
    expect(opts.method).toBe('DELETE')
    expect(opts.credentials).toBe('include')
  })

  test('deleteAccount throws the server detail on failure', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 502,
      json: () => Promise.resolve({ detail: "Couldn't delete your account. Please try again." }),
    })

    await expect(deleteAccount()).rejects.toThrow("Couldn't delete your account")
  })

  test('exportData returns parsed JSON', async () => {
    const mockData = { searches: [], watches: [], export_date: '2026-03-22' }
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => mockData,
    })

    const result = await exportData()

    expect(result).toEqual(mockData)
    const [url] = mockFetch.mock.calls[0]
    expect(url).toContain('/api/auth/export')
  })

  test('exportData throws on non-ok response', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false, status: 403,
      json: async () => ({}),
    })

    await expect(exportData()).rejects.toThrow('Request failed: 403')
  })
})

describe('API: Search History', () => {
  test('saveSearchHistory sends POST request (fire-and-forget)', async () => {
    mockFetch.mockResolvedValueOnce({ ok: true })

    const params: SearchParams = {
      start_date: '2026-06-01',
      end_date: '2026-06-30',
      state: 'WA',
    }
    await saveSearchHistory(params, 3)

    const [url, opts] = mockFetch.mock.calls[0]
    expect(url).toContain('/api/search-history')
    expect(opts.method).toBe('POST')
    const body = JSON.parse(opts.body)
    expect(body.params).toEqual(params)
    expect(body.result_count).toBe(3)
  })

  test('saveSearchHistory does not throw on error (fire-and-forget)', async () => {
    mockFetch.mockRejectedValueOnce(new Error('Network error'))

    const params: SearchParams = {
      start_date: '2026-06-01',
      end_date: '2026-06-30',
    }
    // Should not throw
    await expect(
      saveSearchHistory(params, 0)
    ).resolves.toBeUndefined()
  })
})

describe('API: Search who filter', () => {
  const emptyStream = () => ({
    ok: true,
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: [DONE]\n\n'))
        controller.close()
      },
    }),
  })
  const run = async (params: SearchParams) => {
    mockFetch.mockResolvedValueOnce(emptyStream())
    await searchCampsitesStream(params, vi.fn(), vi.fn(), vi.fn())
    return new URL(mockFetch.mock.calls[0][0], 'http://x').searchParams
  }
  const dates = { start_date: '2026-06-01', end_date: '2026-06-30' }

  test('sends people, equipment and trailer length', async () => {
    const q = await run({ ...dates, people: 5, equipment: 'trailer', rig_length: 30 })
    expect([q.get('people'), q.get('equipment'), q.get('rig_length')]).toEqual(['5', 'trailer', '30'])
  })

  test('sends no length for non-trailers', async () => {
    const q = await run({ ...dates, equipment: 'van', rig_length: 30 })
    expect([q.get('equipment'), q.get('rig_length')]).toEqual(['van', null])
  })

  test('drops an unknown rig from the URL instead of failing', async () => {
    const q = await run({ ...dates, people: 99, equipment: 'boat' })
    expect([q.get('people'), q.get('equipment')]).toEqual([null, null])
  })
})
