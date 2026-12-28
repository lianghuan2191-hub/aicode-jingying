---
name: videohub
description: 鲸影｜视频生成与任务。查看内置平台能力，按用户要求提交文生视频或支持的首尾帧任务，查询已有任务。
---

# 鲸影｜视频生成与任务

从侧栏打开「鲸影」，在同一页切换：

- 「项目」：管理多个剧本项目、角色、场景、分镜和导演预演节点；节点保存在当前工作区。
- 「创作」：选择「视频」「图片」「音频」或「写分镜」。「写分镜」只将需求放入聊天草稿，不自动发送。
- 「任务」：查看生成记录和进度。
- 「平台」：选择内置服务。
- 「接口」：配置图片、图生视频、音频和 ComfyUI。
- 「工具」：查看模板或使用「配置迁移」。

## 内置平台

Use the exact tools declared by `lianghuan2191-hub.whale-shadow`: `platforms`, `generate`, `poll`, and `request`; storyboard and image tools are prefixed `jingju_`. API keys and platform sessions are managed in the plugin configuration page. First call `platforms` and inspect the selected adapter's `integrationType`, `officialApi`, `capabilities`, `configured`, `keyConfigured`, and `sessionConfigured`. Quota descriptions are guidance, not live balances. `configured` only means a credential was saved; it does not confirm account balance, model access, or successful generation. If creation fails with HTTP 402 or an insufficient-balance error, explain the provider billing limit and have the user check the matching account and region. Never retry task creation automatically or switch providers after an ambiguous submission.

Submit `generate` only after the user clearly requests video generation. Provider usage may incur a charge. It accepts one prompt, duration, aspect, model, optional public HTTPS `imageUrl` and `lastFrameUrl`, and optional local task labels `episode_id`, `scene_id`, and `shot_id` (up to 80 characters each). These labels are stored only in local task history and are not sent to providers; use them to match generations to storyboard shots. Zhipu accepts one first frame. MiniMax, Vidu, RunningHub, Agnes, Doubao Seedance, and Wan 3.0 support documented frame inputs. Vidu and RunningHub first/last-frame requests require both URLs; Wan 3.0 first/last-frame mode also requires the first frame when a last frame is supplied. Seedance first/last-frame requests use `ratio: adaptive`. Wan 3.0 requires a saved workspace ID and the same region for the workspace, API key and model. Never pass local paths, private network URLs, cookies, or credentials as prompt or image URL fields.

Doubao Seedance models available in the adapter:
- `doubao-seedance-2-5-260628` and `doubao-seedance-2-5-flash-261115`: 4–30 seconds.
- `doubao-seedance-2-0-260128`, `doubao-seedance-2-0-fast-260128`, and `doubao-seedance-2-0-mini-260615`: 4–15 seconds.
- Flash, Fast and Mini support 480p/720p only; standard models support the resolution choices validated by the provider adapter.

Wan 3.0 uses the Aliyun Bailian business-space endpoint. Select Wan under 「平台」, then set the region and business-space ID in 「创作」; API key, model, region, and workspace must belong together. Models are `wan3.0-video` and `wan3.0-video-prime`. Supported output durations are 2–30 seconds; available resolutions and aspect ratios are validated before submission.

Check `platforms` for advertised modes, integrations and configuration. Do not call a web-only provider as an API or infer official support from a gateway. Connection-check results for Seedance and Wan are deliberately unverified when no safe, non-billable probe exists.

If `generate` returns `RECORD_ERROR`, the upstream task already exists: preserve the returned `taskId`, explain the local-record failure, and never create another task to recover. If it returns `PROCESSING`, call `poll` for that exact platform/task ID only. `waitSeconds: 0` checks once. `POLL_ERROR` and `DOWNLOAD_ERROR` may be retried by polling the same task; do not resubmit generation. On `SUCCESS`, immediately send the returned local file using `sendFile` so the user can review it; do not present a task record or remote URL as a downloaded file.

Session capture is only available for listed web-session adapters. The page checks the exact registered HTTPS host and requests ordinary browser-tool approval. Never read, print, log, or send saved credentials to another host. HttpOnly cookies are not readable by page JavaScript.

## 分镜与图片

Use the namespaced tools declared in the manifest (`jingju_status`, `jingju_generate_image`, `jingju_generate_video`, `jingju_generate_audio`, `jingju_task_status`, `jingju_comfy_check`, `jingju_comfy_submit`, `jingju_generate_batch`, `jingju_project_list`, `jingju_project_status`, `jingju_project_update`, and workflow tools). Follow the `jingju` skill for the gated story-to-storyboard workflow, prompt approvals, image selection, and source-image selection requirements. Never bypass stage approvals or resubmit a task whose prior outcome is uncertain.
