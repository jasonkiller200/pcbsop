/** 前端共用狀態（M1 現場捕捉 + M2 編輯器）。 */
export const state = {
  me: null,
  currentSop: null,
  steps: [],
  selectedStepId: null,
  viewingRevision: null,
  online: typeof navigator !== "undefined" ? navigator.onLine : true,
  outboxCount: 0,
};
