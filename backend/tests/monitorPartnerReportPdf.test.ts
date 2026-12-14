import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { renderPartnerReportPdf } from "../src/services/monitorPartnerReportPdf.js";

function kpi(value: number) {
  return { value, previous: 0, delta: null, sparkline: [value] };
}

const overview = {
  range: { from: "2026-06-30T22:00:00.000Z", to: "2026-09-30T21:59:59.999Z" },
  kpis: {
    users: kpi(2173),
    sessions: kpi(9062),
    actions: kpi(14675),
    apiRequests: kpi(74746),
    errors: kpi(16037),
    avgLatencyMs: kpi(37300),
    avgDurationMs: kpi(585000),
  },
  daily: [],
  topScreens: [],
} as any;

const cause = (c: string, count: number, users: number, share: number) => ({ cause: c, label: c, meaning: "", count, users, share, topEndpoints: [] });

const quality = {
  totalRequests: 74746,
  incomplete: 16037,
  causes: [cause("auth", 4551, 1263, 0.284), cause("client", 1285, 338, 0.08), cause("server", 378, 113, 0.024), cause("network", 4366, 1105, 0.272), cause("unclassified", 5457, 1327, 0.34)],
  serviceFailureRate: 0.0635,
  serviceFailureRateUpper: 0.136,
  serviceAvailability: 0.9365,
  clientRejectionRate: 0.078,
  testTraffic: { requests: 4054, failed: 4054 },
  login: { attempts: 2277, failed: 1296, usersFailed: 700, usersFailedRepeatedly: 135 },
  retryFailures: 0,
  sessionsTotal: 9062,
  sessionsCompletedWork: 5437,
  usersTotal: 2173,
  usersCompletedWork: 1500,
  loginLoopSessions: 0,
  daily: [],
  byService: [
    { service: "KORALINK", requests: 61299, incomplete: 9210, serviceFailures: 2390, clientRejections: 3723, noStatus: 3097, availability: 0.961, incompleteRate: 0.15, p50Ms: 2500, p95Ms: 7600, p99Ms: 59500, users: 5179, usersAffected: 2089 },
    { service: "INTEGRA", requests: 4708, incomplete: 2788, serviceFailures: 1743, clientRejections: 43, noStatus: 1002, availability: 0.63, incompleteRate: 0.592, p50Ms: 918, p95Ms: 18400, p99Ms: 169000, users: 1572, usersAffected: 995 },
    { service: "CUSTOM", requests: 120, incomplete: 20, serviceFailures: 19, clientRejections: 0, noStatus: 1, availability: 0.84, incompleteRate: 0.16, p50Ms: 100, p95Ms: 900, p99Ms: 1500, users: 10, usersAffected: 5 },
  ],
} as any;

const activity = {
  months: [
    { month: "2026-07", activeUsers: 315, sessions: 467, actions: 0, requests: 0, successful: 0, serviceFailures: 0, clientRejections: 0 },
    { month: "2026-09", activeUsers: 1936, sessions: 7116, actions: 13430, requests: 73276, successful: 57560, serviceFailures: 4741, clientRejections: 5825 },
  ],
  weeks: [
    { week: "2026-09-14", activeUsers: 1196, requests: 29535, successful: 23597, serviceFailures: 1513 },
    { week: "2026-09-21", activeUsers: 856, requests: 25634, successful: 20478, serviceFailures: 1734 },
  ],
  hours: Array.from({ length: 24 }, (_, hour) => ({ hour, requests: hour * 10, incomplete: hour })),
  operations: [
    { service: "KORALINK", method: "GET", path: "/api/v1/dcc/stock", requests: 8537, successful: 7605, serviceFailures: 251, clientRejections: 448, p95Ms: 6929, users: 900 },
    { service: "INTEGRA", method: "GET", path: "/intelligrapi/getcustomertransactions", requests: 4693, successful: 1918, serviceFailures: 1730, clientRejections: 43, p95Ms: 18446, users: 740 },
  ],
  logins: { attempts: 2277, succeeded: 981, users: 659 },
};

const incidents = {
  summary: { total: 766, bySeverity: { P1: 461, P2: 118, P3: 186 }, downtimeMinutes: 35856, medianResolutionMinutes: 10, p90ResolutionMinutes: 14 },
  byService: [
    { service: "INTEGRA", label: "Intelligra", payment: false, thresholdPct: 5, incidents: 233, downtimeMinutes: 3456, availability: 0.974, medianResolutionMinutes: 9, meanResolutionMinutes: 15, longestMinutes: 1050, bySeverity: { P1: 183, P2: 46, P3: 4 }, lastIncidentAt: null },
  ],
  incidents: [],
} as any;

const behavior = {
  screens: [
    { screen: "DCC Dashboard Access", views: 2300, users: 743 },
    { screen: "/inventory/cm1a2b3c4d5e6f7g8h9i0jkl", views: 987, users: 225 },
  ],
  journeys: [],
} as any;

const performance = { kpis: { avgLatencyMs: 37300, p95Ms: 7900, p99Ms: 59200 }, endpoints: [] } as any;

const targets = { phase: "Pilot", overall: 0.95, core: 0.97, thirdParty: 0.9, longTerm: 0.995, coreServices: ["KORALINK"] };

const render = (over: Record<string, unknown> = {}) =>
  renderPartnerReportPdf({ projectName: "Marketplace", overview, behavior, performance, quality, activity, incidents, featureFunnels: [], targets, ...over } as any);

describe("partner review report PDF", () => {
  it("renders every section with app activity, API results and a per-service review", () => {
    const body = render().toString("latin1");
    assert.ok(body.startsWith("%PDF-1.4"));
    for (const heading of [
      "Executive Summary",
      "Mobile App Usage & User Activity",
      "API Requests: Success & Failures",
      "Service-by-Service Review",
      "Incidents & Recovery",
      "Joint Actions & Next Review",
      "Glossary",
    ]) {
      assert.ok(body.includes(heading), `missing ${heading}`);
    }
    assert.ok(body.includes("Partner Review"));
    assert.ok(body.includes("Customer transactions"), "operations use plain-language names");
    assert.ok(body.includes("Partner service"), "third-party services are labelled as partners");
    assert.ok(body.includes("September"), "monthly breakdown uses month names");
    assert.ok(body.includes("Organization"));
    assert.ok(body.includes("Rwanda ICT Chamber"));
    assert.ok(body.includes("/FlateDecode"), "partner PNG logos should be embedded");
    assert.ok((body.match(/\/Subtype \/Image/g) ?? []).length >= 4, "all four partner logos should be embedded");
  });

  it("never prints raw API paths, ids or the catch-all service", () => {
    const body = render().toString("latin1");
    assert.ok(!body.includes("/intelligrapi"));
    assert.ok(!body.includes("/api/v1"));
    assert.ok(!body.includes("cm1a2b3c4d5e6f7g8h9i0jkl"));
    assert.ok(!body.includes("CUSTOM"));
  });

  it("still renders with no traffic", () => {
    const empty = {
      ...quality,
      totalRequests: 0,
      incomplete: 0,
      causes: [],
      byService: [],
      sessionsTotal: 0,
      login: { attempts: 0, failed: 0, usersFailed: 0, usersFailedRepeatedly: 0 },
      testTraffic: { requests: 0, failed: 0 },
    };
    const buffer = render({
      quality: empty,
      activity: { months: [], weeks: [], hours: [], operations: [], logins: { attempts: 0, succeeded: 0, users: 0 } },
      incidents: { summary: { total: 0, bySeverity: {}, downtimeMinutes: 0, medianResolutionMinutes: null, p90ResolutionMinutes: null }, byService: [], incidents: [] },
      behavior: { screens: [], journeys: [] },
    });
    assert.ok(buffer.toString("latin1").startsWith("%PDF-1.4"));
  });
});
