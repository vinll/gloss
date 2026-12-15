// 艾宾浩斯遗忘曲线复习计划
const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

// 第 n 轮复习距上一次的间隔：5 分钟、30 分钟、12 小时、1、2、4、7、15、30 天
export const INTERVALS = [5 * MIN, 30 * MIN, 12 * HOUR, DAY, 2 * DAY, 4 * DAY, 7 * DAY, 15 * DAY, 30 * DAY];
export const TOTAL_STAGES = INTERVALS.length;

export function newCard(now = Date.now()) {
  return { stage: 0, due: now + INTERVALS[0], reviews: 0, lapses: 0, mastered: false, lastReview: null };
}

// grade: good 记得 | hard 模糊 | again 忘了
export function review(card, grade, now = Date.now()) {
  const c = { ...card, reviews: card.reviews + 1, lastReview: now };
  if (grade === 'good') {
    c.stage = card.stage + 1;
    if (c.stage >= TOTAL_STAGES) {
      c.mastered = true;
      c.due = null;
    } else {
      c.due = now + INTERVALS[c.stage];
    }
  } else if (grade === 'hard') {
    // 停在本轮，用上一轮的间隔再来一次
    c.due = now + INTERVALS[Math.max(card.stage - 1, 0)];
  } else {
    c.stage = 0;
    c.lapses = card.lapses + 1;
    c.mastered = false;
    c.due = now + INTERVALS[0];
  }
  return c;
}

export function isDue(card, now = Date.now()) {
  return !card.mastered && card.due != null && card.due <= now;
}

export function formatInterval(ms) {
  if (ms < HOUR) return `${Math.max(1, Math.round(ms / MIN))} 分钟`;
  if (ms < DAY) return `${Math.round(ms / HOUR)} 小时`;
  return `${Math.round(ms / DAY)} 天`;
}
