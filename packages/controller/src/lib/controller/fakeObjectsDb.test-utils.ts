/*
 * Test helper without path aliases, so the tests in `test/`, which run from the root of the repository, can use it too
 */

/** An objects database that keeps objects and files in memory */
export interface FakeObjectsDb {
    /** The objects by id */
    objects: Map<string, any>;
    /** The files, by `<id>/<name>` */
    files: Map<string, Buffer>;
    /** How often each object was written */
    writes: Map<string, number>;
    /** The client the code under test gets */
    client: any;
}

/**
 * Create an objects database that keeps objects and files in memory, e.g. for the code that reads and writes the
 * repositories. Every read returns a copy, as a real database does.
 *
 * @param objects the objects it holds at the start
 */
export function fakeObjectsDb(objects: Record<string, unknown> = {}): FakeObjectsDb {
    const db: FakeObjectsDb = {
        objects: new Map(Object.entries(objects).map(([id, obj]) => [id, structuredClone(obj)])),
        files: new Map(),
        writes: new Map(),
        client: null,
    };
    const getObject = (id: string): Promise<any> =>
        Promise.resolve(db.objects.has(id) ? structuredClone(db.objects.get(id)) : null);

    db.client = {
        getObject,
        getObjectAsync: getObject,
        objectExists: (id: string) => Promise.resolve(db.objects.has(id)),
        setObject: (id: string, obj: unknown) => {
            db.objects.set(id, structuredClone(obj));
            db.writes.set(id, (db.writes.get(id) || 0) + 1);
            return Promise.resolve({ id });
        },
        writeFileAsync: (id: string, name: string, data: Buffer | string) => {
            db.files.set(`${id}/${name}`, Buffer.from(data));
            return Promise.resolve();
        },
        readFile: (id: string, name: string) =>
            db.files.has(`${id}/${name}`)
                ? Promise.resolve({ file: Buffer.from(db.files.get(`${id}/${name}`)!), mimeType: 'application/gzip' })
                : Promise.reject(new Error('Not exists')),
        unlinkAsync: (id: string, name: string) =>
            db.files.delete(`${id}/${name}`) ? Promise.resolve() : Promise.reject(new Error('Not exists')),
        readDirAsync: (id: string) =>
            Promise.resolve(
                [...db.files.keys()]
                    .filter(key => key.startsWith(`${id}/`))
                    .map(key => ({ file: key.substring(id.length + 1), isDir: false })),
            ),
        getObjectViewAsync: () => Promise.resolve({ rows: [] }),
    };
    return db;
}
