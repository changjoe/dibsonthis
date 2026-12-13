// The storage-agnostic API the UI uses. Each method maps to one procedure with
// an exact argument set (PostgREST resolves functions by argument names, so
// every call sends all of them, null when empty).
import { createLocalBackend } from './backends/local.js';
import { createSupabaseBackend, createServerBackend } from './backends/rpc.js';

const pick = (a, keys) => Object.fromEntries(keys.map((k) => [k, a[k] ?? null]));
const LIST_FIELDS = ['title', 'occasion', 'event_date', 'owner_name', 'description'];

export function createBackend(config = {}) {
  switch (config.backend) {
    case 'supabase': return createSupabaseBackend(config);
    case 'server': return createServerBackend(config);
    case 'local':
    case undefined: return createLocalBackend();
    default: throw new Error(`Unknown backend "${config.backend}" in config.js`);
  }
}

export function createApi(backend) {
  const call = (fn, args) => backend.call(fn, args);
  return {
    backend,
    // creator
    createList: (a) => call('create_list', pick(a, LIST_FIELDS)),
    getAdminList: (ctx) => call('get_admin_list', { list_id: ctx.listId, admin_key: ctx.adminKey }),
    updateList: (ctx, a) => call('update_list', { list_id: ctx.listId, admin_key: ctx.adminKey, ...pick(a, LIST_FIELDS) }),
    deleteList: (ctx) => call('delete_list', { list_id: ctx.listId, admin_key: ctx.adminKey }),
    saveItem: (ctx, a) => call('save_item', {
      list_id: ctx.listId, admin_key: ctx.adminKey, item_id: a.id ?? null, ...pick(a, ['name', 'url', 'image', 'notes']),
    }),
    deleteItem: (ctx, itemId) => call('delete_item', { list_id: ctx.listId, admin_key: ctx.adminKey, item_id: itemId }),
    reorderItems: (ctx, ids) => call('reorder_items', { list_id: ctx.listId, admin_key: ctx.adminKey, item_ids: ids }),
    replyComment: (ctx, itemId, body) => call('reply_comment', { list_id: ctx.listId, admin_key: ctx.adminKey, item_id: itemId, body }),
    deleteComment: (ctx, commentId) => call('delete_comment', { list_id: ctx.listId, admin_key: ctx.adminKey, comment_id: commentId }),
    uploadImage: (ctx, file) => backend.uploadImage(ctx, file),
    resolveImage: (src) => backend.resolveImage(src),
    // friends & family
    getSharedList: (shareId) => call('get_shared_list', { share_id: shareId }),
    claimItem: (shareId, itemId, claimToken) => call('claim_item', { share_id: shareId, item_id: itemId, claim_token: claimToken }),
    unclaimItem: (shareId, itemId, claimToken) => call('unclaim_item', { share_id: shareId, item_id: itemId, claim_token: claimToken }),
    addComment: (shareId, itemId, body) => call('add_comment', { share_id: shareId, item_id: itemId, body }),
  };
}
