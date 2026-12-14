import express, { Router, Response, NextFunction } from 'express';
import { z } from 'zod';
import { validate } from '../middleware/validate';
import { authenticate, AuthRequest } from '../middleware/auth';
import { requireWorkspaceRole } from '../middleware/rbac';
import { FileRepository, FileQuotaError, SHA256_RE, MAX_FILES_PER_REQUEST, fileLimit, workspaceFileQuota, sha256Of } from '../repositories/FileRepository';
import { WorkspaceRepository } from '../repositories/WorkspaceRepository';

const router = Router();

// Each upload is held in memory while it is hashed and written: two at a time per process, the rest wait unread.
const MAX_CONCURRENT_UPLOADS = 2;
let uploading = 0;
const waiting: Array<() => void> = [];
function uploadSlot(req: AuthRequest, res: Response, next: NextFunction) {
  const start = () => {
    // A client that left while queued fires no 'close' any more: hand the turn on, or the slot is lost.
    if (req.socket.destroyed) return waiting.shift()?.();
    uploading++;
    res.once('close', () => { uploading--; waiting.shift()?.(); });
    next();
  };
  if (uploading < MAX_CONCURRENT_UPLOADS) return start();
  waiting.push(start);
}

// Read per request, so the limit follows the environment. The larger of the two: what a file is used for is known
// only when it is saved (a request checks its own limit then).
const rawFile = (req: AuthRequest, res: Response, next: NextFunction) =>
  express.raw({ type: 'application/octet-stream', limit: Math.max(fileLimit('request'), fileLimit('variable')) })(req, res, next);

router.get('/workspaces/:workspaceId/files', authenticate, requireWorkspaceRole('viewer'), async (req: AuthRequest, res: Response) => {
  return res.json({
    usedBytes: await FileRepository.usedBytes(req.params.workspaceId),
    quotaBytes: workspaceFileQuota(),
    maxFileBytes: fileLimit('request'),
    maxVariableBytes: fileLimit('variable'),
    maxFilesPerRequest: MAX_FILES_PER_REQUEST,
  });
});

// The body is the file itself; its type travels in X-File-Type (a JSON file must not be read by the JSON parser).
router.put('/workspaces/:workspaceId/files/:sha256', authenticate, requireWorkspaceRole('editor'), uploadSlot, rawFile, validate(z.any()), async (req: AuthRequest, res: Response) => {
  const { workspaceId, sha256 } = req.params;
  if (!Buffer.isBuffer(req.body)) return res.status(415).json({ message: 'Send the file as application/octet-stream' });
  if (!SHA256_RE.test(sha256) || sha256Of(req.body) !== sha256) return res.status(400).json({ message: 'The content does not match its sha256' });
  if (!(await WorkspaceRepository.findById(workspaceId))) return res.status(404).json({ message: 'Workspace not found' });
  try {
    await FileRepository.put(workspaceId, sha256, req.body, String(req.get('x-file-type') || 'application/octet-stream'), String(req.user!._id));
  } catch (e) {
    if (!(e instanceof FileQuotaError)) throw e;
    return res.status(413).json({ code: e.code, message: e.message, quotaBytes: workspaceFileQuota() });
  }
  return res.json({ sha256, size: req.body.length, usedBytes: await FileRepository.usedBytes(workspaceId) });
});

router.get('/workspaces/:workspaceId/files/:sha256', authenticate, requireWorkspaceRole('limited'), async (req: AuthRequest, res: Response) => {
  const { workspaceId, sha256 } = req.params;
  const etag = `"${sha256}"`;
  const headers = { ETag: etag, 'Cache-Control': 'private, immutable, max-age=31536000', 'X-Content-Type-Options': 'nosniff' };
  if (!SHA256_RE.test(sha256) || !(await FileRepository.existing(workspaceId, [sha256])).has(sha256)) return res.status(404).json({ message: 'File not found' });
  if (req.get('if-none-match') === etag) return res.set(headers).status(304).end();
  const file = await FileRepository.get(workspaceId, sha256);
  if (!file) return res.status(404).json({ message: 'File not found' });
  // Never rendered by the browser, whatever it holds: the type is the request body's business.
  return res.set({ ...headers, 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment' }).send(file.data);
});

export default router;
