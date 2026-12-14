import { INFRA_MAP_RELEASED } from '@infra/shared'

/**
 * Tính năng làm xong nhưng chưa cho người dùng thấy. Bản phát hành theo cờ ở shared; chạy
 * `pnpm dev` thì luôn hiện để thử tiếp. Main dùng cùng cờ (`infraMapEnabled()` ở ipc/infraMap.ts).
 */
export const INFRA_MAP_VISIBLE: boolean = INFRA_MAP_RELEASED || import.meta.env.DEV
