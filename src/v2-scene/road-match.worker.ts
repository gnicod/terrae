import { matchRoads, type MatchRequest, type MatchResult } from '../v2/match-roads'

export interface MatchJob { id: number; request: MatchRequest }
export interface MatchReply { id: number; result: MatchResult | null }

const scope = self as unknown as {
  onmessage: (event: MessageEvent<MatchJob>) => void
  postMessage(reply: MatchReply, transfer: Transferable[]): void
}

scope.onmessage = ({ data: { id, request } }) => {
  try {
    const result = matchRoads(request)
    const { pending, wayId, t, dir, d, turn } = result
    scope.postMessage({ id, result }, [pending.buffer, wayId.buffer, t.buffer, dir.buffer, d.buffer, turn.buffer])
  } catch {
    // The client still owns the samples and can match in small slices.
    scope.postMessage({ id, result: null }, [])
  }
}
