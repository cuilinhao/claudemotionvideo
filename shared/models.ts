// 工作台、任务校验和上游调用共用白名单。只有确认支持动画输入输出的模型才可加入。
export const MODEL_IDS = ['claude-opus-5-5', 'claude-opus-5-6', 'gpt-6.3-astra'] as const;
export type AnimationModel = (typeof MODEL_IDS)[number];
export const DEFAULT_MODEL: AnimationModel = 'claude-opus-5-5';

export const MODEL_LABELS: Record<AnimationModel, string> = {
  'claude-opus-5-5': 'Claude Opus 5.5',
  'claude-opus-5-6': 'Claude Opus 5.6',
  'gpt-6.3-astra': 'GPT-6.3 Astra',
};
export const MODEL_SHORT_LABELS: Record<AnimationModel, string> = {
  ...MODEL_LABELS,
  'claude-opus-5-5': 'Opus 5.5',
  'claude-opus-5-6': 'Opus 5.6',
};

export function isAnimationModel(value: unknown): value is AnimationModel {
  return typeof value === 'string' && MODEL_IDS.some(id => id === value);
}
