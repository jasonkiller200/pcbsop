/** 前端共用狀態（M1 最小）。 */
export const state = {
  me: null,
  steps: [],
  online: typeof navigator !== "undefined" ? navigator.onLine : true,
  outboxCount: 0,
};