import { describe, it, expect } from "vitest";
import { create, fromBinary, toBinary } from "@bufbuild/protobuf";
import { GCClient, MutationTimeout } from "../src/gc/client.js";
import { GCMsg } from "../src/emsg.js";
import { wrapClientToGC, parseClientFromGC } from "../src/gc/envelope.js";
import {
  CMsgGCCStrike15_v2_MatchListRequestTournamentGamesSchema,
  CMsgGCCStrike15_v2_MatchListSchema,
  CMsgGCCstrike15_v2_ClientRedeemMissionRewardSchema,
  CSOAccountSeasonalOperationSchema,
} from "../src/gen/csgo/cstrike15_gcmessages_pb.js";
import { CMsgSOSingleObjectSchema } from "../src/gen/csgo/gcsdk_gcmessages_pb.js";
import type { CMClient } from "../src/cm/client.js";
import { buildSyntheticCacheSubscribed, makeEconItem, soItem, type EconItemOpts } from "../src/testing/synthetic.js";
import { itemApplied } from "../src/gc/item-ops.js";
import { craftSouvenir, readMatches, souvenirPrice } from "../src/gc/souvenir.js";

function offlineGc(items: EconItemOpts[], tokens: number | null) {
  const handlers: Array<(b: Uint8Array) => void> = [];
  const sent: Array<{ type: number; body: Uint8Array }> = [];
  const fakeCm = { connection: {
    addHandler: (_e: number, cb: (b: Uint8Array) => void) => { handlers.push(cb); return () => {}; },
    get isClosed() { return false; },
    sendMessage: (_e: number, b: Uint8Array) => { const m = parseClientFromGC(b); sent.push({ type: m.gcMsgType, body: m.body }); },
  } };
  const gc = new GCClient(fakeCm as unknown as CMClient);
  const feed = (t: number, b: Uint8Array) => handlers.forEach((h) => h(wrapClientToGC(t, b)));
  feed(GCMsg.SOCacheSubscribed, buildSyntheticCacheSubscribed(items.map((o) => makeEconItem(o))));
  if (tokens != null) feed(GCMsg.SOCreate, balance(tokens));
  return { gc, feed, sent };
}

const balance = (tokens: number) => toBinary(CMsgSOSingleObjectSchema, create(CMsgSOSingleObjectSchema, {
  typeId: 40, objectData: toBinary(CSOAccountSeasonalOperationSchema, create(CSOAccountSeasonalOperationSchema, { seasonValue: 13, redeemableBalance: tokens })),
}));

// MP9 | Orange Peel (Well-Worn), converted live 2026-12-07 into a Souvenir of Spirit vs MOUZ with sh1ro's autograph.
const MP9 = { id: 54335780029n, defIndex: 34, paintWear: 0.42873823642730713, paintSeed: 577, rarity: 2, quality: 4 };
const SOUVENIR = { ...MP9, id: 54817466124n, quality: 12, stickers: [{ slot: 0, id: 12070 }, { slot: 1, id: 11833 }, { slot: 2, id: 11817 }, { slot: 3, id: 1690 }] };
const order = { itemId: "54335780029", campaignId: 13, matchId: "3858106555060715521", playerId: 121219047 };

describe("readMatches", () => {
  const list = (eventId: number) => toBinary(CMsgGCCStrike15_v2_MatchListSchema, create(CMsgGCCStrike15_v2_MatchListSchema, {
    msgrequestid: 9146,
    matches: [{
      matchid: 3858106555060715521n, matchtime: 1796570865,
      roundstatsLegacy: {
        mapId: 2, teamScores: [13, 9],
        reservation: {
          tournamentTeams: [{ teamId: 81, teamTag: "SPIR", teamName: "Team Spirit" }, { teamId: 106, teamTag: "MOUZ", teamName: "MOUZ" }],
          tournamentEvent: { eventId, eventStageId: 90, eventStageName: "Stage III - Decider Match 3 of 3" },
        },
      },
    }],
    tournamentinfo: { tournamentEvent: { eventId } },
  }));

  it("asks for the event's games and reads each match's stage, map, teams and score (shape live 2026-12-07)", async () => {
    const { gc, feed, sent } = offlineGc([], null);
    const p = readMatches(gc, 27, 2000);
    expect(sent[0].type).toBe(9146);
    expect(fromBinary(CMsgGCCStrike15_v2_MatchListRequestTournamentGamesSchema, sent[0].body).eventid).toBe(27);
    feed(9139, list(26));
    feed(9139, list(27));
    expect(await p).toEqual([{
      matchId: "3858106555060715521", time: 1796570865, stageId: 90, stageName: "Stage III - Decider Match 3 of 3", mapId: 2,
      teams: [{ teamId: 81, tag: "SPIR", name: "Team Spirit" }, { teamId: 106, tag: "MOUZ", name: "MOUZ" }], scores: [13, 9],
    }]);
  });
});

describe("souvenirPrice", () => {
  it("is flat by rarity, Consumer to Covert, as CS2 lists it (live 2026-12-07)", () => {
    expect([1, 2, 3, 4, 5, 6].map(souvenirPrice)).toEqual([150, 300, 625, 1250, 2500, 5000]);
    expect([null, 0, 7].map(souvenirPrice)).toEqual([null, null, null]);
  });
});

describe("craftSouvenir", () => {
  it("sends the weapon and the autograph's player in volatile_shop and the match in souvenir_matchid, and resolves with the Souvenir's id (live 2026-12-07)", async () => {
    const { gc, feed, sent } = offlineGc([MP9], 300);
    const p = craftSouvenir(gc, order, 5000);
    expect(sent[0].type).toBe(9209);
    const m = fromBinary(CMsgGCCstrike15_v2_ClientRedeemMissionRewardSchema, sent[0].body);
    expect({ campaign: m.campaignId, balance: m.redeemableBalance, cost: m.expectedCost, shop: m.volatileShop, match: m.souvenirMatchid })
      .toEqual({ campaign: 13, balance: 300, cost: 300, shop: [54335780029n, 121219047n], match: 3858106555060715521n });
    // Steam's order: SODestroy of the weapon, SOCreate of the Souvenir, then the balance.
    feed(GCMsg.SODestroy, soItem(MP9));
    feed(GCMsg.SOCreate, soItem(SOUVENIR));
    feed(GCMsg.SOUpdate, balance(0));
    expect(await p).toBe("54817466124");
    expect(gc.cache.get("54817466124")?.isSouvenir).toBe(true);
  });

  it("leaves the player out when none is chosen, as CS2 does for its default autograph", async () => {
    const { gc, sent } = offlineGc([MP9], 300);
    void craftSouvenir(gc, { ...order, playerId: undefined }, 20).catch(() => {});
    expect(fromBinary(CMsgGCCstrike15_v2_ClientRedeemMissionRewardSchema, sent[0].body).volatileShop).toEqual([54335780029n]);
  });

  it("converts a Souvenir again: confirmed by the new id, not by the quality", async () => {
    const scraped = { ...SOUVENIR, stickers: [] };
    const { gc, feed } = offlineGc([scraped], 300);
    const p = craftSouvenir(gc, { ...order, itemId: "54817466124" }, 5000);
    const again = { ...SOUVENIR, id: 54900000000n };
    feed(GCMsg.SODestroy, soItem(scraped));
    feed(GCMsg.SOCreate, soItem(again));
    feed(GCMsg.SOUpdate, balance(0));
    expect(await p).toBe("54900000000");
  });

  it("times out, ambiguous, when Steam does not answer", async () => {
    const { gc } = offlineGc([MP9], 300);
    await expect(craftSouvenir(gc, order, 30)).rejects.toBeInstanceOf(MutationTimeout);
  });

  it.each<[string, EconItemOpts[], number | null, string]>([
    ["an item not in the inventory", [], 300, "is not in the inventory"],
    ["an item in a storage unit", [{ ...MP9, casketId: 5000000000001n }], 300, "is not in the inventory"],
    ["a knife (quality 3)", [{ ...MP9, quality: 3 }], 300, "only a normal or Souvenir weapon converts"],
    ["a weapon with stickers", [{ ...MP9, stickers: [{ slot: 0, id: 5032 }] }], 300, "has stickers"],
    ["a rarity with no price", [{ ...MP9, rarity: 7 }], 300, "has no Souvenir price"],
    ["too few tokens", [MP9], 299, "costs 300 tokens; the balance is 299"],
    ["no token balance", [MP9], null, "costs 300 tokens; the balance is 0"],
  ])("refuses %s and sends nothing", async (_what, items, tokens, message) => {
    const { gc, sent } = offlineGc(items, tokens);
    await expect(craftSouvenir(gc, order, 2000)).rejects.toThrow(message);
    expect(sent).toEqual([]);
  });

  it.each([
    ["the weapon still there", false, true, 0, false],
    ["the Souvenir there but the tokens not taken", true, true, 300, false],
    ["a Souvenir under a new id and the tokens taken", true, true, 0, true],
  ] as const)("itemApplied with %s", (_what, destroyed, created, tokensAfter, expected) => {
    const { gc, feed } = offlineGc([MP9], 300);
    if (destroyed) feed(GCMsg.SODestroy, soItem(MP9));
    if (created) feed(GCMsg.SOCreate, soItem(SOUVENIR));
    feed(GCMsg.SOUpdate, balance(tokensAfter));
    const intent = { kind: "craftSouvenir" as const, ...order, tokens: 300, tokensBefore: 300, was: { defIndex: 34, paintIndex: null, paintSeed: 577, paintWear: Math.fround(0.42873823642730713), isStatTrak: false } };
    expect(itemApplied(gc.cache, intent)).toBe(expected);
  });
});
