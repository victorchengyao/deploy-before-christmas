/**
 * Everything the team is expected to edit lives in this file:
 * bug copy, durations, and the operator's script hints.
 *
 * The server reads it at start-up and sends the copy to every page,
 * so a change here needs a server restart but no front-end rebuild.
 */

export interface BugConfig {
  /** Error line shown on phones and the big screen. */
  error: string
  /** Exactly three options: A, B, C. */
  options: [string, string, string]
}

export interface PotatoRoundConfig {
  /** How many bugs are loose in this round. */
  bugs: number
  /** Round length in seconds. */
  seconds: number
}

export interface ShowConfig {
  bugs: BugConfig[]
  vote: {
    /** Voting window per bug, in seconds. */
    seconds: number
  }
  potato: {
    rounds: PotatoRoundConfig[]
    /** "Get ready" pause before the bugs appear. */
    countInMs: number
    /** A holder who does not tap for this long loses the bug automatically. */
    autoHopMs: number
    /** No automatic hops during the last stretch, so the final holder is someone watching. */
    freezeMs: number
  }
  charge: {
    /** The room should fill the tree in about this many seconds. */
    targetSeconds: number
    /** Assumed average taps per active person per second. */
    tapsPerPersonPerSec: number
    /** Floor for the target, so a tiny rehearsal crowd still has to work for it. */
    minTarget: number
  }
  tap: {
    /** Phones batch taps for this long before reporting. */
    batchMs: number
    /** Taps counted per device per second; the rest are dropped. */
    maxPerSec: number
  }
  /** A phone counts as active if it is visible and was heard from this recently. */
  activeWindowMs: number
  /**
   * Operator script hints, keyed by cue id. `vote:open` applies to every
   * voting round; `vote:2:open` overrides it for bug 3 only.
   */
  hints: Record<string, string>
}

export const config: ShowConfig = {
  bugs: [
    {
      error: '404: Chimney Not Found',
      options: ['Use the door', 'Build a chimney', 'Blame the PM'],
    },
    {
      error: 'NullPointerException: reindeer is null',
      options: ['Check with HR', 'Hire an intern', 'Use a drone'],
    },
    {
      error: 'ASR Error: "gifts" → "GIFs"',
      options: ['Send GIFs anyway', "Use Fano's model", 'Shout louder'],
    },
    {
      error: 'Only fails in production',
      options: ['Ship my laptop', 'Roll back', 'Call it a feature'],
    },
  ],

  vote: { seconds: 10 },

  potato: {
    rounds: [
      { bugs: 1, seconds: 25 },
      { bugs: 3, seconds: 20 },
    ],
    countInMs: 3000,
    autoHopMs: 4000,
    freezeMs: 3000,
  },

  charge: {
    targetSeconds: 20,
    tapsPerPersonPerSec: 4,
    minTarget: 150,
  },

  tap: { batchMs: 250, maxPerSec: 15 },

  activeWindowMs: 6000,

  hints: {
    lobby: '开场。等主持人请大家扫码，人数差不多了再点 Next。',
    warmup: '旁白说“先试试你的手机”后进入。看到灯泡在闪就可以继续。',
    'vote:open': '旁白读完报错信息再点。10 秒后自动揭晓，也可以提前点 Next 截止。',
    'vote:reveal': '等台上演员对结果做出反应，再点 Next 让它变绿。',
    'vote:passed': '绿了。等台上说下一个 bug 再点。',
    'vote:0:open': '等旁白说完 “Build status?” 再点。',
    escape: '四格全绿后触发警报。等台上喊完 “It escaped!” 再点。',
    'potato:run': '倒计时归零自动结束。卡住就点 Next 强制结束。',
    'potato:done': '等中招的人站起来、台上互动完再点。',
    interlude: '台上表演“需求变更”。网站安静等待，演完再点。',
    'lights:dark': '确认酒店已调暗灯光，再点进入全黑。',
    'lights:red': '旁白喊 “Team Red!” 时点。',
    'lights:green': '旁白喊 “Team Green!” 时点。',
    'lights:charge': '旁白喊 “Charge!” 时点。充不满就用“加 10%”或“直接充满”。',
    deployed: '结束画面，停在这里合影。',
  },
}
