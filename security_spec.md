# Security Specification & Invariants (Firestore Rules TDD)

## 1. Data Invariants
1. User profiles (`/users/{userId}`) contain PII (`email`) and may only be read/written by `request.auth.uid == userId` or verified `isAdmin()`.
2. Users cannot self-assign admin privileges on `/users/{userId}` or `/admins/{userId}`.
3. Video projects (`/projects/{projectId}`) must specify `ownerUid == request.auth.uid` on creation, validate server timestamps (`request.time`), and enforce strict field types/sizes.
4. Segments (`/projects/{projectId}/segments/{segmentId}`) must belong to an existing parent project owned by `request.auth.uid`.
5. Terminal project state (`completed`) locks non-admin mutations against overwriting finished export metadata unless transitioning via explicit retry/render actions or by `isAdmin()`.
6. Platform config (`/platformConfig/{configId}`) is readable for client capability discovery and writable only by `isAdmin()`.

## 2. Adversarial Test Vectors ("Dirty Dozen")
1. Unauthenticated read/write on `/users/{uid}` -> `PERMISSION_DENIED`
2. Authenticated non-owner reading another user's `/users/{otherUid}` PII -> `PERMISSION_DENIED`
3. User creating `/users/{uid}` with injected ghost field `isAdmin: true` -> `PERMISSION_DENIED`
4. User writing `/admins/{uid}` to escalate privileges -> `PERMISSION_DENIED`
5. Spoofed admin email with `email_verified == false` -> `PERMISSION_DENIED`
6. Unbounded `list` scraping on `/projects` without owner/admin filter -> `PERMISSION_DENIED`
7. Creating `/projects/{id}` with `ownerUid` set to another user's UID -> `PERMISSION_DENIED`
8. Updating `/projects/{id}` to reassign `ownerUid` or `createdAt` -> `PERMISSION_DENIED`
9. Client-forged `createdAt` / `updatedAt` timestamp != `request.time` -> `PERMISSION_DENIED`
10. Oversized 10 KB string poisoning in `projectId` or `filename` -> `PERMISSION_DENIED`
11. Orphaned segment write under non-existent `/projects/missing/segments/seg1` -> `PERMISSION_DENIED`
12. Non-admin modifying `/platformConfig/global` supported modes -> `PERMISSION_DENIED`
