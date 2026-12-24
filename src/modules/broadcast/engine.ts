// 여러 세션에 같은 지시를 보낸다.

import * as fs from 'fs';
import { join } from 'path';
import { IBroadcastResult, ISessionAttachment } from '../../core/sessionHub/common/sessionHub.js';
import { addressedTaskKey } from '../../core/sessionHub/common/taskFlow.js';
import { MANAGE_ATTACHMENT_DAYS, COMMAND_CENTER_SENDER, excerpt } from '../../core/sessionHub/node/hubShared.js';
import { HubModule } from '../../core/sessionHub/node/hubModule.js';

export class BroadcastModule extends HubModule {
	/** 관리창이 다른 앱의 세션에 보낸 그림(attachments/manage)은 이만큼 지나면 지운다. */
	private async pruneManageAttachments(dir: string): Promise<void> {
		const cutoff = Date.now() - MANAGE_ATTACHMENT_DAYS * 24 * 60 * 60 * 1000;
		const names = await fs.promises.readdir(dir).catch(() => [] as string[]);
		for (const name of names) {
			const path = join(dir, name);
			const stat = await fs.promises.stat(path).catch(() => undefined);
			if (stat?.isFile() && stat.mtimeMs < cutoff) {
				await fs.promises.rm(path, { force: true }).catch(() => undefined);
			}
		}
	}

	/**
	 * 다른 앱의 세션(버스 받은 편지함)에는 첨부를 그대로 보낼 수 없어, 붙여넣은 이미지는 자료 폴더(attachments/manage)에 저장하고
	 * 지시 글 끝에 "첨부 파일: <경로>" 줄로 적는다. 파일 첨부는 원본 경로를 적는다.
	 */
	private async withAttachmentPaths(text: string, attachments: readonly ISessionAttachment[]): Promise<string> {
		if (!attachments.length) {
			return text;
		}
		const dir = join(this.hub.options.dataDir, 'attachments', 'manage');
		await this.pruneManageAttachments(dir);
		const lines: string[] = [];
		for (const attachment of attachments) {
			const path = attachment.path || (attachment.data ? await this.hub.saveAttachmentData(dir, attachment.name, attachment.data) : undefined);
			if (path) {
				lines.push(`첨부 파일: ${path}`);
			}
		}
		return [text, ...lines].filter(Boolean).join('\n');
	}

	async broadcast(sessionIds: readonly string[], text: string, attachments: readonly ISessionAttachment[] = []): Promise<IBroadcastResult> {
		await this.hub.ready;
		const body = text.trim();
		if (!body && !attachments.length) {
			throw new Error('보낼 지시가 비어 있습니다.');
		}
		const ids = [...new Set(sessionIds)];
		if (!ids.length) {
			throw new Error('지시를 받을 세션을 고르세요.');
		}
		const failed: { id: string; name: string; error: string }[] = [];
		const targets: string[] = [];
		let externalText: string | undefined; // 다른 앱의 세션에 보낼 글 (첨부는 저장한 경로를 글 끝에 적는다)
		// 일감 카드에 보낸 지시는 글머리에 [AI-1] 이 붙는다. 대괄호 없이 'AI-1 처럼' 으로 시작한 말은 참고일 뿐이다.
		const addressed = /^\s*\[[^\]]+\]/.test(body) ? addressedTaskKey(body) : undefined;
		for (const id of ids) {
			const runtime = this.hub.runtimes.get(id);
			if (runtime) {
				const refusal = this.hub.reviewerRefusal(runtime);
				if (refusal) {
					failed.push({ id, name: runtime.record.name, error: refusal });
					continue;
				}
				try {
					// 글 가운데에 적힌 일감은 따라가지 않고, 글머리에 적힌 일감만 그 일감의 지시로 본다
					const adopt = !!addressed && this.hub.mentionedTask(runtime, body) === addressed;
					await this.hub.submit(runtime, body, attachments, { broadcast: true, adopt });
					targets.push(runtime.record.name);
				} catch (error) {
					failed.push({ id, name: runtime.record.name, error: (error as Error).message });
				}
				continue;
			}
			// 다른 앱의 세션: 버스의 받은 편지함으로 전한다. 그 세션이 session_inbox 로 확인하면 읽는다.
			const bus = this.hub.use('bus');
			const external = bus?.externalSessions.find(session => session.id === id);
			if (external && bus?.connected) {
				try {
					externalText ??= await this.withAttachmentPaths(body, attachments);
					await bus.request('send', { from: COMMAND_CENTER_SENDER.id, fromName: COMMAND_CENTER_SENDER.name, fromKind: 'user', to: id, text: externalText });
					targets.push(external.name);
				} catch (error) {
					failed.push({ id, name: external.name, error: (error as Error).message });
				}
				continue;
			}
			failed.push({ id, name: external?.name ?? id, error: '세션을 찾지 못했습니다. 지워졌거나 연결이 끊겼을 수 있습니다.' });
		}
		if (targets.length) {
			this.hub.addReport({ kind: 'instruction', text: excerpt(body || `첨부 ${attachments.length}개`), targets });
		}
		return { sent: targets.length, failed };
	}
}
