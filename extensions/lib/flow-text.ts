/**
 * pi-atrium's wording of the flow core's messages (packages/provenflow/src/flow/messages.ts).
 * The core says what happened as a code with its values; the words people read are pi-atrium's,
 * here, the same as before the core held none. No pi imports: bin/pi-atrium runs it with plain node.
 */
import type { FlowMessage, StageNameMessage } from "../../packages/provenflow/src/flow/messages.ts";
import type { BlockedOn, Status } from "../../packages/provenflow/src/flow/requirement.ts";
import type { StageType } from "../../packages/provenflow/src/flow/stages.ts";

export const STATUS_LABEL: Record<Status, string> = {
	queued: "排隊中（等空出位置）",
	planning: "規劃中",
	plan_review: "計畫待你確認",
	implementing: "實作中",
	verifying: "驗證中（檢查 / review）",
	in_pr: "PR 階段",
	delivered: "已交付，等你確認收下",
	blocked: "卡住，需要你決定",
	done: "完成",
	killed: "已殺掉",
	cancelled: "已取消",
};

/** Why a blocked requirement needs the person, when it is more than a plain decision. */
function blockedWhy(b: BlockedOn): string {
	if (b.reason === "permission") return `等你處理權限確認${b.terminal ? `：${b.terminal}` : ""}`;
	if (b.reason !== "dependency" || !b.waitsOn) return `原因：${b.reason}`;
	return b.waitsOnStatus ? `等的 ${b.waitsOn} ${STATUS_LABEL[b.waitsOnStatus]}，不會完成` : `等的 ${b.waitsOn} 不在看板上`;
}

/** Waiting on another requirement, nothing for the person to do: which one and where it is. */
const heldBy = (b: BlockedOn) => (b.waitsOnStatus === "done" ? `等的 ${b.waitsOn} 已完成，可以繼續` : `等 ${b.waitsOn}（${STATUS_LABEL[b.waitsOnStatus!]}）`);

/** A blocked requirement by its reason. A plain decision (and a board file with no reason) reads as STATUS_LABEL.blocked. */
function blockedLabel(b: BlockedOn): string {
	if (!b.needsPerson) return `${heldBy(b)}，不需要你處理`;
	return b.reason === "decision" ? STATUS_LABEL.blocked : `${STATUS_LABEL.blocked}（${blockedWhy(b)}）`;
}

const TYPE_LABEL: Record<StageType, string> = {
	approve: "等你核准",
	implement: "實作",
	gate: "檢查",
	hook: "執行指令",
	pr: "開 PR",
	verify: "等你驗證",
	wait: "等待",
};

function stageName(m: StageNameMessage): string {
	switch (m.code) {
		case "stage.label":
			return m.label;
		case "stage.pr":
			return `開 ${m.name} PR`;
		case "stage.verify":
			return `你驗證 ${m.env}`;
		case "stage.wait":
			return `${m.pr} PR merge`;
		case "stage.hook":
			return `執行 ${m.run}`;
		case "stage.type":
			return TYPE_LABEL[m.type];
	}
}

/** The words for a flow message, in Traditional Chinese (Taiwan). */
export function say(m: FlowMessage): string {
	const at = (n: number) => `flow 第 ${n} 個關卡`;
	switch (m.code) {
		case "stage.label":
		case "stage.pr":
		case "stage.verify":
		case "stage.wait":
		case "stage.hook":
		case "stage.type":
			return stageName(m);
		case "flow.preset":
			return `flow 目前要直接寫成關卡陣列（"${m.preset}" 這種企業預設之後才支援）。`;
		case "flow.empty":
			return "flow 必須是非空的關卡陣列。";
		case "flow.not_object":
			return `${at(m.at)}不是物件。`;
		case "flow.bad_type":
			return `${at(m.at)}的 type「${m.type}」不支援。可用：${m.allowed.join("、")}`;
		case "flow.unknown_fields":
			return `${at(m.at)}（${m.type}）不認得這些欄位：${m.fields.join("、")}。可用：id、${m.allowed.join("、")}`;
		case "flow.pr_base":
			return `${at(m.at)}（pr）要有 base（目標分支）。`;
		case "flow.env_repeated":
			return `${at(m.at)}：環境名稱 ${m.name} 重複了。`;
		case "flow.not_positive":
			return `${at(m.at)}：${m.field} 要是正整數。`;
		case "flow.verify_env":
			return `${at(m.at)}（verify）的 env 要是前面某個 pr 關卡的名稱。`;
		case "flow.wait_for":
			return `${at(m.at)}（wait）目前只支援 "for": "merged"。`;
		case "flow.wait_pr":
			return `${at(m.at)}（wait）的 pr 要是前面某個 pr 關卡的名稱。`;
		case "flow.hook_run":
			return `${at(m.at)}（hook）要有 run（指令）。`;
		case "flow.bad_id":
			return `${at(m.at)}的 id「${m.id}」只能用小寫英數與 -。`;
		case "flow.id_repeated":
			return `${at(m.at)}的 id「${m.id}」重複了，請給每個關卡不同的 id。`;
		case "blocked.verify":
			return `${m.env} 還沒有經過使用者確認驗證通過。請回報總管，等使用者核准。`;
		case "blocked.approve":
			return `「${stageName(m.stage)}」還沒有經過使用者核准。請用 req_update 回報（例如 plan_review），等使用者透過總管核准。`;
		case "blocked.pr":
			return `${m.name} 的 PR 還沒開。`;
		case "blocked.stage":
			return `要先完成關卡「${stageName(m.stage)}」（${m.id}）：用 stage_done 完成它。`;
		case "status":
			return STATUS_LABEL[m.status];
		case "status.blocked":
			return blockedLabel(m);
		case "attention.blocked":
			return m.needsPerson ? `〔${blockedWhy(m)}〕${m.note}` : heldBy(m);
		case "attention.verify":
			return m.prs.map((p) => `${p.env} ${p.url}`).join("、");
		case "attention.overdue":
			return `過期 ${m.days} 天，指標：${m.metric}`;
	}
}
