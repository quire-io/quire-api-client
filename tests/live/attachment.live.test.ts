/**
 * Live API tests for file attachments on tasks (A1, A2) and comments (A3,
 * A4).
 *
 * Wire contract: POST /task/attach/{taskOid}/{filename} (and
 * /comment/attach/{commentOid}/{filename}) accept a raw-bytes body with
 * the caller's Content-Type. Response shape: { name, url, length }, where
 * `url` is a presigned download link. QuireClient wraps both via
 * `attachTaskFile` / `attachCommentFile`.
 *
 * The comment endpoint's byId form is explicitly rejected server-side
 * (boeneo `comment_api.dart:93`) — only the OID form is exposed.
 *
 * On subsequent GET /task/{oid} or GET /comment/{oid}, the attachment
 * appears in `attachments[]`; the per-entry shape is captured via console
 * output so future read-side wiring can match it.
 *
 * Dec 9 2026: GET /att/{type}/{ownerOid}/{key}/{name}, a stored file's
 * `url` with `/api` inserted, downloads it with the access token
 * (`downloadFile`): a task's attachment (A9, A10), a comment's (A12) and a
 * file in a File field (A11).
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type {
  QuireAttachment,
  QuireComment,
  QuireTask,
} from "../../src/index.js";
import { hasTokens, liveClient, readEnv, runTag } from "./helpers.js";

describe.skipIf(!hasTokens)("Live API — /task/attach", () => {
  const client = liveClient();
  const PROJECT_OID = readEnv("QUIRE_TEST_PROJECT_OID");
  // A space checks the server decodes the name (Oct 23 2026); it used to
  // save `My%20Report.md` as is.
  const FILE_NAME = `${runTag} attach.md`;
  const FILE_BODY = `# ${runTag}\n\nProbe payload for the attach contract.\n`;
  const FILE_BYTES = new TextEncoder().encode(FILE_BODY);

  let taskOid: string | undefined;
  let attachmentUrl: string | undefined;

  beforeAll(async () => {
    const t = await client.createTask(PROJECT_OID, {
      name: `${runTag}-attach-host`,
    });
    taskOid = t.oid;
  });

  afterAll(async () => {
    if (taskOid) await client.deleteTask(taskOid).catch(() => {});
  });

  it("A1 attachTaskFile uploads raw bytes and returns { name, url, length }", async () => {
    const att = await client.attachTaskFile(
      taskOid!,
      FILE_NAME,
      FILE_BYTES,
      "text/markdown; charset=utf-8",
    );
    console.log("[A1] body:", att);

    expect(att.name).toBe(FILE_NAME);
    expect(typeof att.url).toBe("string");
    expect(att.url).toMatch(/^https?:\/\//);
    expect(att.length).toBe(FILE_BYTES.byteLength);
  });

  it("A2 getTask reflects the new attachment", async () => {
    const task = (await client.getTask(taskOid!)) as QuireTask & {
      attachments?: Array<Record<string, unknown>>;
    };
    const atts = task.attachments ?? [];
    console.log("[A2] attachments[]:", atts);

    expect(atts.length).toBeGreaterThanOrEqual(1);
    const match = atts.find(
      (a) => a.name === FILE_NAME || a.filename === FILE_NAME,
    );
    expect(match).toBeTruthy();
    // Absolute since Oct 30 2026; it was relative (`/att/...`) here, and
    // absolute only on the attach response.
    expect(match!.url).toMatch(/^https:\/\//);
    attachmentUrl = match!.url as string;
  });

  it("A9 downloadFile returns the attachment's bytes, type and name", async () => {
    const file = await client.downloadFile(attachmentUrl!);
    console.log("[A9]", { ...file, bytes: file.bytes.byteLength });

    expect(file.status).toBe(200);
    expect(file.bytes).toEqual(FILE_BYTES);
    expect(file.contentType).toMatch(/^text\/markdown/);
    expect(file.name).toBe(FILE_NAME);
    expect(file.etag).toBeTruthy();
    expect(file.lastModified).toBeTruthy();
  });

  it("A10 range is 206, past the end 416; an unchanged file is 304; a wrong key 404", async () => {
    const part = await client.downloadFile(attachmentUrl!, { range: "bytes=0-9" });
    expect(part.status).toBe(206);
    expect(part.bytes).toEqual(FILE_BYTES.slice(0, 10));
    expect(part.contentRange).toBe(`bytes 0-9/${FILE_BYTES.byteLength}`);

    await expect(
      client.downloadFile(attachmentUrl!, { range: "bytes=99999-" }),
    ).rejects.toThrow(/Quire API error 416/);

    const whole = await client.downloadFile(attachmentUrl!);
    const byEtag = await client.downloadFile(attachmentUrl!, {
      ifNoneMatch: whole.etag!,
    });
    expect(byEtag.status).toBe(304);
    expect(byEtag.bytes.byteLength).toBe(0);
    const byDate = await client.downloadFile(attachmentUrl!, {
      ifModifiedSince: whole.lastModified!,
    });
    expect(byDate.status).toBe(304);

    // The parts of the url can't be rebuilt: a wrong key is 404.
    const wrongKey = attachmentUrl!.replace(
      /\/([^/]+)\/([^/]+)$/,
      "/zzzzzzzz/$2",
    );
    await expect(client.downloadFile(wrongKey)).rejects.toThrow(
      /Quire API error 404/,
    );
  });
});

describe.skipIf(!hasTokens)("Live API — /comment/attach", () => {
  const client = liveClient();
  const PROJECT_OID = readEnv("QUIRE_TEST_PROJECT_OID");
  const FILE_NAME = `${runTag} comment attach.md`;
  const FILE_BODY = `# ${runTag}\n\nProbe payload for comment attachment.\n`;
  const FILE_BYTES = new TextEncoder().encode(FILE_BODY);

  let taskOid: string | undefined;
  let commentOid: string | undefined;

  beforeAll(async () => {
    // Host task — comments are owned by tasks or chats. A task host is
    // simpler to set up than a chat and exercises the more common path.
    const task = await client.createTask(PROJECT_OID, {
      name: `${runTag}-comment-attach-host`,
    });
    taskOid = task.oid;
    const c = await client.addComment(taskOid, `${runTag}-comment-attach`);
    commentOid = c.oid;
  });

  afterAll(async () => {
    // Deleting the host task cascades to comments + their attachments.
    if (taskOid) await client.deleteTask(taskOid).catch(() => {});
  });

  it("A3 attachCommentFile uploads raw bytes and returns the same shape", async () => {
    const att = await client.attachCommentFile(
      commentOid!,
      FILE_NAME,
      FILE_BYTES,
      "text/markdown; charset=utf-8",
    );
    console.log("[A3] body:", att);

    expect(att.name).toBe(FILE_NAME);
    expect(typeof att.url).toBe("string");
    expect(att.url).toMatch(/^https?:\/\//);
    expect(att.length).toBe(FILE_BYTES.byteLength);
  });

  it("A4 getComment reflects the new attachment", async () => {
    const comment = (await client.getComment(commentOid!)) as QuireComment & {
      attachments?: Array<Record<string, unknown>>;
    };
    const atts = comment.attachments ?? [];
    console.log("[A4] attachments[]:", atts);

    expect(atts.length).toBeGreaterThanOrEqual(1);
    const match = atts.find(
      (a) => a.name === FILE_NAME || a.filename === FILE_NAME,
    );
    expect(match).toBeTruthy();
    expect(match!.url).toMatch(/^https:\/\//);
  });

  it("A12 downloadFile returns a comment's attachment", async () => {
    const comment = await client.getComment(commentOid!);
    const att = (comment.attachments as QuireAttachment[] | undefined)?.find(
      (a) => a.name === FILE_NAME,
    );
    expect(att?.url).toMatch(/\/att\/Co\//);

    const file = await client.downloadFile(att!.url);
    expect(file.status).toBe(200);
    expect(file.bytes).toEqual(FILE_BYTES);
  });
});

// Dec 4 2026: `?field=` uploads into a task's File custom field instead of
// its attachments. The field's name has a space and a `+`, which the query
// must send as `+` and `%2B`. A8 covers the by-ID form,
// /task/attach/id/{projectId}/{taskId}/{filename}. A6 also checks the
// shape of the field's files on a task's GET, which Dec 7 2026 made that
// of an `attachments[]` entry.
describe.skipIf(!hasTokens)("Live API — /task/attach?field= and /task/attach/id/", () => {
  const client = liveClient();
  const PROJECT_ID = readEnv("QUIRE_TEST_PROJECT_ID");
  const PROJECT_OID = readEnv("QUIRE_TEST_PROJECT_OID");
  const FILE_FIELD = `${runTag} files+1`;
  const TEXT_FIELD = `${runTag} text`;
  const enc = (s: string) => new TextEncoder().encode(s);

  let taskOid: string | undefined;
  let taskId: number | undefined;
  const fields: string[] = [];

  beforeAll(async () => {
    await client.addProjectField(PROJECT_OID, { name: FILE_FIELD, type: "file" });
    fields.push(FILE_FIELD);
    await client.addProjectField(PROJECT_OID, { name: TEXT_FIELD, type: "text" });
    fields.push(TEXT_FIELD);
    const t = await client.createTask(PROJECT_OID, {
      name: `${runTag}-attach-field-host`,
    });
    taskOid = t.oid;
    taskId = t.id;
  });

  afterAll(async () => {
    if (taskOid) await client.deleteTask(taskOid).catch(() => {});
    for (const name of fields) {
      await client.removeProjectField(PROJECT_OID, name).catch(() => {});
    }
  });

  it("A5 attachTaskFile({ field }) uploads into a File field and returns { name, url, length }", async () => {
    const body = enc(`# ${runTag}\n\nInto a File field.\n`);
    const att = await client.attachTaskFile(
      taskOid!,
      "first.md",
      body,
      "text/markdown; charset=utf-8",
      { field: FILE_FIELD },
    );
    console.log("[A5] body:", att);

    expect(att.name).toBe("first.md");
    expect(att.url).toMatch(/^https:\/\//);
    expect(att.length).toBe(body.byteLength);
  });

  it("A6 a second upload adds to the field's files, and attachments[] stays empty", async () => {
    await client.attachTaskFile(
      taskOid!,
      "second.md",
      enc("second"),
      "text/markdown; charset=utf-8",
      { field: FILE_FIELD },
    );

    const task = await client.getTask(taskOid!);
    const value = task[FILE_FIELD] as Array<Record<string, unknown>> | undefined;
    console.log("[A6] field value:", value, "attachments:", task.attachments);

    expect(value?.map((f) => f.name)).toEqual(["first.md", "second.md"]);
    // Dec 7 2026: each file has the shape of an `attachments[]` entry,
    // `createdAt` an ISO 8601 string and `createdBy` a user object. They
    // were milliseconds since the epoch and the uploader's OID.
    const me = await client.getMe();
    for (const f of value!) {
      expect(f.url).toMatch(/^https:\/\//);
      expect(f.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
      expect((f.createdBy as { oid?: string } | undefined)?.oid).toBe(me.oid);
    }
    expect(task.attachments ?? []).toEqual([]);
  });

  it("A7 a field that isn't a File field, or no such field, is 400", async () => {
    for (const field of [TEXT_FIELD, `${runTag} missing`]) {
      await expect(
        client.attachTaskFile(taskOid!, "x.md", enc("x"), "text/markdown", {
          field,
        }),
      ).rejects.toThrow(/Quire API error 400/);
    }
  });

  it("A8 attachTaskFileByProjectAndId uploads into attachments[], or into the field with { field }", async () => {
    const plain = await client.attachTaskFileByProjectAndId(
      PROJECT_ID,
      taskId!,
      "by id.md",
      enc("by id"),
      "text/markdown; charset=utf-8",
    );
    expect(plain.name).toBe("by id.md");
    expect(plain.url).toMatch(/^https:\/\//);

    const intoField = await client.attachTaskFileByProjectAndId(
      PROJECT_ID,
      taskId!,
      "third.md",
      enc("third"),
      "text/markdown; charset=utf-8",
      { field: FILE_FIELD },
    );
    expect(intoField.name).toBe("third.md");

    const task = await client.getTask(taskOid!);
    const value = task[FILE_FIELD] as Array<Record<string, unknown>> | undefined;
    console.log("[A8] field value:", value, "attachments:", task.attachments);

    expect(task.attachments?.map((a) => a.name)).toEqual(["by id.md"]);
    expect(value?.map((f) => f.name)).toEqual(["first.md", "second.md", "third.md"]);
  });

  it("A11 downloadFile returns a file in a File field", async () => {
    const task = await client.getTask(taskOid!);
    const value = task[FILE_FIELD] as QuireAttachment[] | undefined;
    const third = value?.find((f) => f.name === "third.md");

    const file = await client.downloadFile(third!.url);
    expect(file.status).toBe(200);
    expect(new TextDecoder().decode(file.bytes)).toBe("third");
    expect(file.name).toBe("third.md");
  });
});
