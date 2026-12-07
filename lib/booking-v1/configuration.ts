export function resolveStagingBookingBaseUrl(baseUrl?: string, environment?: string): string {
  if (environment !== 'staging') {
    throw new Error('De Booking API is nog niet expliciet als staging ingesteld.');
  }
  if (!baseUrl?.trim()) throw new Error('Het HTTPS-adres van de staging-API ontbreekt.');
  const url = new URL(baseUrl.trim());
  if (
    url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
    url.pathname.replace(/\/+$/, '') !== '/api/booking/v1'
  ) throw new Error('Gebruik een HTTPS-stagingadres dat eindigt op /api/booking/v1.');
  return `${url.origin}/api/booking/v1`;
}

export type ProofProvider = (request: {
  method: string; path: string; body: unknown; idempotencyKey?: string;
}) => Promise<Record<string, string>>;

/** Guard the generated client before it can issue any network request. */
export function createBookingRequestGuard(options: {
  baseUrl?: string; environment?: string; platform: string; proof?: ProofProvider;
}) {
  return async (request: {
    url: string; method: string; headers: Headers; body: BodyInit | null | undefined;
  }) => {
    const base = resolveStagingBookingBaseUrl(options.baseUrl, options.environment);
    const url = new URL(request.url);
    if (url.origin !== new URL(base).origin || url.search || url.hash ||
        !url.pathname.startsWith('/api/booking/v1/')) {
      throw new Error('De app mag uitsluitend de ingestelde gedeelde staging-API gebruiken.');
    }
    if (options.platform !== 'ios' && options.platform !== 'android') {
      throw new Error('Boekingen vereisen een gecontroleerde native app op een toestel.');
    }
    const path = url.pathname.slice('/api/booking/v1'.length);
    const publicRead = request.method === 'GET' && ['/config', '/health/live', '/health/ready'].includes(path);
    const statusRead = request.method === 'GET' &&
      /^\/requests\/[a-f0-9-]{36}$/i.test(path) &&
      /^Booking [A-Za-z0-9_-]{43}$/.test(request.headers.get('Authorization') ?? '');
    const protectedWrite = request.method === 'POST' &&
      ['/places/search', '/quotes', '/requests', '/attempts/recover'].includes(path);
    if (!publicRead && !statusRead && !protectedWrite) throw new Error('Deze API-operatie is niet vrijgegeven.');
    request.headers.set('X-Cab4Sure-Contract-Version', '1');
    if (protectedWrite) {
      if (!options.proof) throw new Error('Echte toestelverificatie is nog niet aangesloten. Er is niets verstuurd.');
      const headers = await options.proof({
        method: request.method, path: url.pathname,
        body: typeof request.body === 'string' ? JSON.parse(request.body) : {},
        idempotencyKey: request.headers.get('Idempotency-Key') ?? undefined,
      });
      const expected = options.platform === 'ios' ? 'ios-app-attest' : 'android-play-integrity';
      if (headers['X-Cab4Sure-Proof-Mode'] !== expected || !headers['X-Cab4Sure-Proof'] ||
          !headers['X-Cab4Sure-Challenge-Id'] || !headers['X-Cab4Sure-Challenge'] ||
          !/^[a-f0-9]{64}$/.test(headers['X-Cab4Sure-Body-Hash'] ?? '') ||
          (options.platform === 'ios' && !/^[A-Za-z0-9+/]{43}=$/.test(headers['X-Cab4Sure-Key-Id'] ?? ''))) {
        throw new Error('Geldige native verificatie ontbreekt. Er is niets verstuurd.');
      }
      for (const [name, value] of Object.entries(headers)) {
        if (/^X-Cab4Sure-(Proof-Mode|Proof|Key-Id|Challenge-Id|Challenge|Body-Hash)$/i.test(name)) {
          request.headers.set(name, value);
        }
      }
    }
  };
}

export function createBookingRequestPolicy(options: Parameters<typeof createBookingRequestGuard>[0], now = Date.now) {
  const guard = createBookingRequestGuard(options);
  let retryAt = 0;
  return {
    async beforeRequest(request: Parameters<typeof guard>[0]) {
      if (now() < retryAt) throw new Error(`Wacht nog ${Math.ceil((retryAt - now()) / 1000)} seconden voordat u opnieuw probeert.`);
      await guard(request);
    },
    onResponse(response: { status: number; headers: Headers }) {
      if (response.status !== 429) return;
      const value = response.headers.get('Retry-After');
      const delay = value && /^\d+$/.test(value)
        ? Number(value) * 1000
        : value ? Date.parse(value) - now() : 5000;
      retryAt = Math.max(retryAt, now() + Math.max(5000, Number.isFinite(delay) ? delay : 5000));
    },
  };
}
