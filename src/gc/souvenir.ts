import { create, toBinary, fromBinary } from "@bufbuild/protobuf";
import {
  CMsgGCCStrike15_v2_MatchListRequestTournamentGamesSchema,
  CMsgGCCStrike15_v2_MatchListSchema,
} from "../gen/csgo/cstrike15_gcmessages_pb.js";
import type { GCClient } from "./client.js";
import { runItemOp, skinPrint } from "./item-ops.js";
import { awaitReply } from "./request.js";

const MATCH_LIST = 9139;
const REQUEST_TOURNAMENT_GAMES = 9146;
const NORMAL_QUALITY = 4;
const SOUVENIR_QUALITY = 12;

/** One played match of a Major. `mapId` is Steam's map number; `scores` follow `teams`. */
export interface TournamentMatch {
  matchId: string; time: number; stageId: number; stageName: string; mapId: number;
  teams: Array<{ teamId: number; tag: string; name: string }>; scores: number[];
}

/** Reads a Major's played matches, as CS2's MatchListAPI does for the event (9146 → 9139): what a Souvenir can commemorate. */
export function readMatches(gc: GCClient, eventId: number, timeoutMs: number): Promise<TournamentMatch[]> {
  return awaitReply(gc, MATCH_LIST, timeoutMs, "the Major's matches", (body) => {
    const list = fromBinary(CMsgGCCStrike15_v2_MatchListSchema, body);
    if (list.tournamentinfo?.tournamentEvent?.eventId !== eventId) return undefined;
    return list.matches.flatMap((m) => {
      const stats = m.roundstatsLegacy, res = stats?.reservation, ev = res?.tournamentEvent;
      if (!stats || !res || !ev) return [];
      return [{
        matchId: String(m.matchid), time: m.matchtime, stageId: ev.eventStageId, stageName: ev.eventStageName, mapId: stats.mapId,
        teams: res.tournamentTeams.map((t) => ({ teamId: t.teamId, tag: t.teamTag, name: t.teamName })), scores: [...stats.teamScores],
      }];
    });
  }, () => gc.sendRaw(REQUEST_TOURNAMENT_GAMES, toBinary(CMsgGCCStrike15_v2_MatchListRequestTournamentGamesSchema, create(CMsgGCCStrike15_v2_MatchListRequestTournamentGamesSchema, { eventid: eventId })), { proto: true }));
}

/** Convert to Souvenir's price in a Major's tokens by the weapon's rarity */
export const SOUVENIR_PRICES: Readonly<Record<number, number>> = { 1: 150, 2: 300, 3: 625, 4: 1250, 5: 2500, 6: 5000 };

/** The price for an item of this rarity; null when CS2 lists none. */
export const souvenirPrice = (rarity: number | null): number | null => (rarity != null && SOUVENIR_PRICES[rarity]) || null;

export interface SouvenirOrder {
  /** The weapon to convert: a normal or Souvenir one with no stickers, outside storage units. */
  itemId: string;
  /** The Major's `credits_id`, whose token balance pays (13 for Singapore 2026). */
  campaignId: number;
  /** A played match of the Major, from readMatches. */
  matchId: string;
  /** The autograph: the account id of a player in the match. Without one Steam picks (not yet seen live). */
  playerId?: number;
}

/** Converts a weapon into a Souvenir of a Major match, spending the Major's tokens. Resolves with the Souvenir's new id. */
export async function craftSouvenir(gc: GCClient, order: SouvenirOrder, timeoutMs: number): Promise<string> {
  const item = gc.cache.get(order.itemId);
  if (!item || item.casketId) throw new Error(`item ${order.itemId} is not in the inventory`);
  if (item.quality !== NORMAL_QUALITY && item.quality !== SOUVENIR_QUALITY) throw new Error(`item ${order.itemId} has quality ${item.quality}: only a normal or Souvenir weapon converts`);
  if (item.stickers.length) throw new Error(`item ${order.itemId} has stickers: CS2 removes them before converting`);
  const price = souvenirPrice(item.rarity);
  if (price == null) throw new Error(`item ${order.itemId} has rarity ${item.rarity}, which has no Souvenir price`);
  const balance = gc.cache.tokenBalance(order.campaignId) ?? 0;
  if (balance < price) throw new Error(`the Souvenir costs ${price} tokens; the balance is ${balance}`);
  const { itemId } = await runItemOp(gc, {
    kind: "craftSouvenir", itemId: order.itemId, campaignId: order.campaignId, matchId: order.matchId, playerId: order.playerId ?? null,
    tokens: price, tokensBefore: balance, was: skinPrint(item),
  }, timeoutMs);
  return itemId;
}
