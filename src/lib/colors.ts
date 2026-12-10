/** one colour per voice, the same everywhere that voice appears. red is never one of them: red means recording */
export const VOICE_COLORS = ['#5b5bd6', '#12a594', '#d9730d', '#c2409f', '#2f7fd8', '#7a8f1f'];
export const voiceColor = (index: number) => VOICE_COLORS[((index % VOICE_COLORS.length) + VOICE_COLORS.length) % VOICE_COLORS.length];
