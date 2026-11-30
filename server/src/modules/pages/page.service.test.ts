import { beforeEach, describe, expect, it, vi } from 'vitest';
import { admin, manager, database, repository } from '../../../tests/fixtures/access.fixture';
import { pageData, pageCatalog } from '../../../tests/fixtures/page.fixture';
import { schemaCatalogService, SchemaCatalogNotReadyError } from '../../core/schema-catalog';
import { PageService } from './page.service';
import type { PageRepository } from './repository/repository.interface';
import { PageReferencedByMenuError } from './page.errors';
import { queryEngineService } from '../../core/query-engine';
import type { MenuService } from '../menu/menu.service';
import type { MenuRepository } from '../menu/repository/repository.interface';
import type { MenuItem } from '../menu/menu.types';

function harness() {
    const db = database();
    const access = repository();
    const createAccess = vi.fn(() => access);
    const repo = {
        list: vi.fn<PageRepository['list']>(async () => [{ pageId: 42, name: 'Заказы' }]),
        create: vi.fn<PageRepository['create']>(async () => 42),
        appendAudit: vi.fn<PageRepository['appendAudit']>(async () => {}),
        get: vi.fn<PageRepository['get']>(async () => ({ ...pageData(), pageId: 42, revision: 1 })),
        update: vi.fn<PageRepository['update']>(async () => true),
        getForDeletion: vi.fn<PageRepository['getForDeletion']>(async () => ({ ...pageData(), pageId: 42, revision: 1 })),
        hasMenuReferences: vi.fn<PageRepository['hasMenuReferences']>(async () => false),
        delete: vi.fn<PageRepository['delete']>(async () => true),
    };
    const createRepository = vi.fn(() => repo);
    const getMenu = vi.fn<MenuService['getMenu']>(async () => [{
        id: 7, parentId: null, pageId: 42, slug: 'orders', name: 'Orders',
        icon: null, iconType: 'icon', sortOrder: 0, isActive: true,
        canView: true, canCreate: true, canUpdate: true, canDelete: true,
    }]);
    const service = new PageService(db.provider, { type: 'mysql', createRepository: createAccess }, createRepository, { getMenu });
    const menuItem: MenuItem = { id: 7, parentId: null, pageId: null, slug: 'orders', name: 'Orders', icon: null, iconType: 'icon', sortOrder: 0, isActive: true };
    const menuRepo = {
        readAll: vi.fn(async () => [menuItem]),
        pageExistsForUpdate: vi.fn(async () => true),
        save: vi.fn(async () => 7),
        appendAudit: vi.fn(async () => {}),
    };
    const createMenu = vi.fn(() => menuRepo as unknown as MenuRepository);
    const configuringService = new PageService(db.provider, { type: 'mysql', createRepository: createAccess }, createRepository, { getMenu }, createMenu);
    return { ...db, access, createAccess, repo, createRepository, service, getMenu, configuringService, menuRepo, createMenu, menuItem };
}

beforeEach(() => vi.restoreAllMocks());

describe('PageService.getBySlug', () => {
    it('returns the same page as get by page ID, resolving the menu binding', async () => {
        const h = harness();
        const bySlug = await h.service.getBySlug('orders', admin);
        expect(bySlug).toEqual(await h.service.get(42, admin));
        expect(h.getMenu).toHaveBeenCalledWith(admin);
        expect(h.repo.get).toHaveBeenCalledWith(42);
        expect(h.repo.get).not.toHaveBeenCalledWith(7);
    });
    it('checks page access before looking up navigation', async () => {
        const h = harness();
        await expect(h.service.getBySlug('orders', manager)).rejects.toMatchObject({ status: 403 });
        expect(h.getMenu).not.toHaveBeenCalled();
        expect(h.repo.get).not.toHaveBeenCalled();
    });
    it.each(['missing', 'unbound'])('returns 404 for %s destinations', async (kind) => {
        const h = harness();
        const rows = await h.getMenu(admin);
        h.getMenu.mockResolvedValue(kind === 'missing' ? [] : rows.map(row => ({ ...row, pageId: null })));
        await expect(h.service.getBySlug('orders', admin)).rejects.toMatchObject({ status: 404, code: kind === 'unbound' ? 'PAGE.NOT_CONFIGURED' : 'COMMON.NOT_FOUND' });
        expect(h.repo.get).not.toHaveBeenCalled();
    });
    it('returns 404 when the linked page no longer exists', async () => {
        const h = harness();
        h.repo.get.mockResolvedValue(null);
        await expect(h.service.getBySlug('orders', admin)).rejects.toMatchObject({ status: 404 });
    });
    it.each(['menu', 'page'])('propagates %s loading failures', async (source) => {
        const h = harness();
        const error = new Error('Read failed');
        if (source === 'menu') h.getMenu.mockRejectedValue(error);
        else h.repo.get.mockRejectedValue(error);
        await expect(h.service.getBySlug('orders', admin)).rejects.toBe(error);
    });
});

describe('PageService.configureForMenu', () => {
    it('creates and binds a page with both audits on the same transaction executor', async () => {
        vi.spyOn(schemaCatalogService, 'getAuthorizationCatalog').mockResolvedValue(pageCatalog());
        const h = harness();
        await expect(h.configuringService.configureForMenu('orders', { mode: 'create', page: pageData() }, admin, 'request-1')).resolves.toEqual({ pageId: 42, revision: 1 });
        expect(h.transaction).toHaveBeenCalledOnce();
        expect(h.createMenu).toHaveBeenCalledWith(h.executor);
        expect(h.createRepository).toHaveBeenCalledWith(h.executor);
        expect(h.menuRepo.readAll).toHaveBeenCalledWith(true);
        expect(h.menuRepo.save).toHaveBeenCalledWith(expect.objectContaining({ pageId: 42, slug: 'orders' }), 1, 7);
        expect(h.repo.appendAudit).toHaveBeenCalledWith(42, 'create', 1, null, expect.any(Object), 'request-1');
        expect(h.menuRepo.appendAudit).toHaveBeenCalledWith(7, 'update', 1, h.menuItem, expect.objectContaining({ pageId: 42 }), 'request-1');
    });
    it('locks an existing page before menu rows without creating another page', async () => {
        const h = harness();
        await h.configuringService.configureForMenu('orders', { mode: 'existing', pageId: 42 }, admin);
        expect(h.menuRepo.pageExistsForUpdate).toHaveBeenCalledWith(42);
        expect(h.menuRepo.pageExistsForUpdate.mock.invocationCallOrder[0]).toBeLessThan(h.menuRepo.readAll.mock.invocationCallOrder[0]);
        expect(h.repo.create).not.toHaveBeenCalled();
    });
    it('does not overwrite a destination configured by another request', async () => {
        const h = harness();
        h.menuRepo.readAll.mockResolvedValue([{ ...h.menuItem, pageId: 99 }]);
        await expect(h.configuringService.configureForMenu('orders', { mode: 'existing', pageId: 42 }, admin)).rejects.toMatchObject({ status: 409 });
        expect(h.menuRepo.save).not.toHaveBeenCalled();
    });
    it.each(['missing', 'inactive', 'inactive-parent', 'missing-parent', 'cycle'])('rejects %s menu destinations', async kind => {
        const h = harness();
        const item = { ...h.menuItem };
        if (kind === 'inactive') item.isActive = false;
        if (kind === 'missing-parent' || kind === 'cycle' || kind === 'inactive-parent') Object.assign(item, { parentId: kind === 'cycle' ? 7 : 8 });
        h.menuRepo.readAll.mockResolvedValue(kind === 'missing' ? [] : kind === 'inactive-parent' ? [item, { ...item, id: 8, parentId: null, slug: 'parent', isActive: false }] : [item]);
        await expect(h.configuringService.configureForMenu('orders', { mode: 'existing', pageId: 42 }, admin)).rejects.toMatchObject({ status: 404 });
        expect(h.menuRepo.save).not.toHaveBeenCalled();
    });
    it('checks admin rights before reads and rechecks them inside the transaction', async () => {
        const h = harness();
        await expect(h.configuringService.configureForMenu('orders', { mode: 'existing', pageId: 42 }, manager)).rejects.toMatchObject({ status: 403 });
        expect(h.transaction).not.toHaveBeenCalled();
        vi.mocked(h.access.isActiveSystemAdminForUpdate).mockResolvedValue(false);
        await expect(h.configuringService.configureForMenu('orders', { mode: 'existing', pageId: 42 }, admin)).rejects.toMatchObject({ status: 403 });
        expect(h.menuRepo.save).not.toHaveBeenCalled();
    });
    it('rejects invalid source configs before creating a page', async () => {
        vi.spyOn(schemaCatalogService, 'getAuthorizationCatalog').mockResolvedValue(pageCatalog());
        const h = harness();
        const page = pageData();
        page.config.source.resourceId = 3;
        await expect(h.configuringService.configureForMenu('orders', { mode: 'create', page }, admin)).rejects.toMatchObject({ status: 400 });
        expect(h.repo.create).not.toHaveBeenCalled();
    });
    it('propagates bind/audit failures out of the transaction instead of reporting success', async () => {
        vi.spyOn(schemaCatalogService, 'getAuthorizationCatalog').mockResolvedValue(pageCatalog());
        const h = harness();
        h.menuRepo.appendAudit.mockRejectedValue(new Error('audit failed'));
        await expect(h.configuringService.configureForMenu('orders', { mode: 'create', page: pageData() }, admin)).rejects.toThrow('audit failed');
    });
});

describe('PageService.getRows', () => {
    it('maps only visible rows to config IDs after trimming the pagination probe', async () => {
        vi.spyOn(schemaCatalogService, 'getAuthorizationCatalog').mockResolvedValue(pageCatalog());
        const h = harness();
        const page = { ...pageData(), pageId: 42, revision: 1 };
        page.config.fields[0].id = 'orderTotal';
        page.config.list.columns = ['orderTotal'];
        page.config.list.sorting.allowed = ['orderTotal'];
        h.repo.get.mockResolvedValue(page);
        const rows = Array.from({ length: 25 }, (_, total) => ({ total, internal_note: 'private' }));
        // Техническая 26-я строка не попадает ни в ответ, ни в преобразование.
        vi.spyOn(queryEngineService, 'execute').mockResolvedValue({ rows: [...rows, {}], affectedRows: 0 });
        const result = await h.service.getRows(42, { offset: 0 }, admin);
        expect(result.rows).toEqual(rows.map(({ total }) => ({ orderTotal: total })));
        expect(result.pagination.hasMore).toBe(true);
    });

    it('rejects an engine result missing a selected column', async () => {
        vi.spyOn(schemaCatalogService, 'getAuthorizationCatalog').mockResolvedValue(pageCatalog());
        vi.spyOn(queryEngineService, 'execute').mockResolvedValue({ rows: [{}], affectedRows: 0 });
        const h = harness();
        await expect(h.service.getRows(42, { offset: 0 }, admin)).rejects.toThrow('missing an expected column');
    });

    it.each([0, 24, 25, 26])('returns a bounded page and correct hasMore for %s fetched rows', async (count) => {
        vi.spyOn(schemaCatalogService, 'getAuthorizationCatalog').mockResolvedValue(pageCatalog());
        const rows = Array.from({ length: count }, (_, total) => ({ total }));
        const execute = vi.spyOn(queryEngineService, 'execute').mockResolvedValue({
            rows, affectedRows: 0, insertId: 77, raw: { internal: 'must not leave the service' },
        });
        const h = harness();
        const result = await h.service.getRows(42, { offset: 50 }, admin);
        expect(execute).toHaveBeenCalledWith(expect.objectContaining({ limit: 26, offset: 50 }), admin);
        expect(result).toEqual({
            pageId: 42, revision: 1, rows: rows.slice(0, 25),
            pagination: { limit: 25, offset: 50, hasMore: count > 25 },
        });
        expect(rows).toHaveLength(count);
        expect(h.transaction).not.toHaveBeenCalled();
    });

    it('uses the requested allowed size, including the maximum configured size', async () => {
        vi.spyOn(schemaCatalogService, 'getAuthorizationCatalog').mockResolvedValue(pageCatalog());
        const execute = vi.spyOn(queryEngineService, 'execute').mockResolvedValue({ rows: [], affectedRows: 0 });
        const h = harness();
        const page = { ...pageData(), pageId: 42, revision: 7 };
        page.config.list.pagination.pageSizeOptions.push(100);
        h.repo.get.mockResolvedValue(page);
        const result = await h.service.getRows(42, { offset: 0, limit: 100 }, admin);
        expect(execute).toHaveBeenCalledWith(expect.objectContaining({ limit: 101, offset: 0 }), admin);
        expect(result).toMatchObject({ revision: 7, pagination: { limit: 100, offset: 0, hasMore: false } });
    });

    it('rejects non-admins before reading a page or executing a query', async () => {
        const execute = vi.spyOn(queryEngineService, 'execute');
        const h = harness();
        await expect(h.service.getRows(42, { offset: 0 }, manager)).rejects.toMatchObject({ status: 403 });
        expect(h.repo.get).not.toHaveBeenCalled();
        expect(execute).not.toHaveBeenCalled();
    });

    it('does not execute a query for a missing page', async () => {
        const execute = vi.spyOn(queryEngineService, 'execute');
        const h = harness();
        h.repo.get.mockResolvedValue(null);
        await expect(h.service.getRows(42, { offset: 0 }, admin)).rejects.toMatchObject({ status: 404 });
        expect(execute).not.toHaveBeenCalled();
    });

    it('does not hide engine failures as an empty successful page', async () => {
        vi.spyOn(schemaCatalogService, 'getAuthorizationCatalog').mockResolvedValue(pageCatalog());
        vi.spyOn(queryEngineService, 'execute').mockRejectedValue(new Error('Query denied or failed'));
        const h = harness();
        await expect(h.service.getRows(42, { offset: 0 }, admin)).rejects.toThrow('Query denied or failed');
    });
});

describe('PageService.create: catalog and transactional access checks', () => {
    it('validates the catalog before writing and uses the same transactional executor for both repositories', async () => {
        const load = vi.spyOn(schemaCatalogService, 'getAuthorizationCatalog').mockResolvedValue(pageCatalog());
        const h = harness();
        const data = pageData();
        await expect(h.service.create(data, admin, 'request-1')).resolves.toEqual({ pageId: 42, revision: 1 });
        expect(load).toHaveBeenCalledOnce();
        expect(h.transaction).toHaveBeenCalledOnce();
        expect(load.mock.invocationCallOrder[0]).toBeLessThan(h.transaction.mock.invocationCallOrder[0]);
        expect(h.createAccess).toHaveBeenCalledWith(h.executor);
        expect(h.createRepository).toHaveBeenCalledWith(h.executor);
        expect(h.access.isActiveSystemAdminForUpdate).toHaveBeenCalledWith(admin.userId);
        expect(h.repo.create).toHaveBeenCalledWith(data, admin.userId);
        expect(vi.mocked(h.access.isActiveSystemAdminForUpdate).mock.invocationCallOrder[0]).toBeLessThan(h.repo.create.mock.invocationCallOrder[0]);
    });

    it('rejects a non-admin before loading the catalog or starting a transaction', async () => {
        const load = vi.spyOn(schemaCatalogService, 'getAuthorizationCatalog').mockResolvedValue(pageCatalog());
        const h = harness();
        await expect(h.service.create(pageData(), manager)).rejects.toMatchObject({ status: 403 });
        expect(load).not.toHaveBeenCalled();
        expect(h.transaction).not.toHaveBeenCalled();
    });

    it('rejects an administrator revoked after authentication without creating the page', async () => {
        vi.spyOn(schemaCatalogService, 'getAuthorizationCatalog').mockResolvedValue(pageCatalog());
        const h = harness();
        vi.mocked(h.access.isActiveSystemAdminForUpdate).mockResolvedValue(false);
        await expect(h.service.create(pageData(), admin)).rejects.toMatchObject({ status: 403, code: 'ACCESS.ADMIN_REQUIRED' });
        expect(h.repo.create).not.toHaveBeenCalled();
    });

    it('rejects invalid catalog references before starting the write transaction', async () => {
        vi.spyOn(schemaCatalogService, 'getAuthorizationCatalog').mockResolvedValue(pageCatalog());
        const h = harness();
        const data = pageData();
        data.config.fields[0].fieldId = 999;
        await expect(h.service.create(data, admin)).rejects.toMatchObject({ status: 400 });
        expect(h.transaction).not.toHaveBeenCalled();
        expect(h.repo.create).not.toHaveBeenCalled();
    });

    it('preserves a catalog loading failure without attempting a write', async () => {
        const error = new SchemaCatalogNotReadyError();
        vi.spyOn(schemaCatalogService, 'getAuthorizationCatalog').mockRejectedValue(error);
        const h = harness();
        await expect(h.service.create(pageData(), admin)).rejects.toBe(error);
        expect(h.transaction).not.toHaveBeenCalled();
    });

    it('propagates database failures rather than returning a successful page ID', async () => {
        vi.spyOn(schemaCatalogService, 'getAuthorizationCatalog').mockResolvedValue(pageCatalog());
        const h = harness();
        const error = new Error('Insert failed');
        h.repo.create.mockRejectedValue(error);
        await expect(h.service.create(pageData(), admin)).rejects.toBe(error);
        expect(h.repo.appendAudit).not.toHaveBeenCalled();
    });
});

describe('PageService.list', () => {
    it('returns only selector metadata using the ordinary executor', async () => {
        const h = harness();
        const row = { pageId: 42, name: 'Заказы', config: { private: true }, description: 'Internal' };
        h.repo.list.mockResolvedValue([row]);
        const query = { q: 'Заказы', limit: 25, offset: 0 };
        await expect(h.service.list(query, admin)).resolves.toEqual({
            items: [{ pageId: 42, name: 'Заказы' }], pagination: { limit: 25, offset: 0, hasMore: false },
        });
        expect(h.repo.list).toHaveBeenCalledWith(query);
        expect(h.createRepository).toHaveBeenCalledWith(h.provider);
        expect(h.transaction).not.toHaveBeenCalled();
    });

    it('removes the lookahead row and reports more results', async () => {
        const h = harness();
        h.repo.list.mockResolvedValue([{ pageId: 1, name: 'A' }, { pageId: 2, name: 'B' }, { pageId: 3, name: 'C' }]);
        await expect(h.service.list({ q: '', limit: 2, offset: 4 }, admin)).resolves.toEqual({
            items: [{ pageId: 1, name: 'A' }, { pageId: 2, name: 'B' }],
            pagination: { limit: 2, offset: 4, hasMore: true },
        });
    });

    it('treats exactly limit rows as the last page', async () => {
        const h = harness();
        expect((await h.service.list({ q: '', limit: 1, offset: 0 }, admin)).pagination.hasMore).toBe(false);
    });

    it('returns an empty successful result for no matches', async () => {
        const h = harness();
        h.repo.list.mockResolvedValue([]);
        await expect(h.service.list({ q: 'Нет совпадений', limit: 25, offset: 0 }, admin)).resolves.toEqual({
            items: [], pagination: { limit: 25, offset: 0, hasMore: false },
        });
    });

    it('rejects non-admins before constructing or calling the repository', async () => {
        const h = harness();
        await expect(h.service.list({ q: '', limit: 25, offset: 0 }, manager)).rejects.toMatchObject({ status: 403 });
        expect(h.createRepository).not.toHaveBeenCalled();
        expect(h.repo.list).not.toHaveBeenCalled();
    });

    it('preserves database failures instead of returning an empty selector', async () => {
        const h = harness();
        const error = new Error('List failed');
        h.repo.list.mockRejectedValue(error);
        await expect(h.service.list({ q: '', limit: 25, offset: 0 }, admin)).rejects.toBe(error);
    });
});

describe('PageService.delete', () => {
    it('deletes and audits the locked snapshot using one transactional executor without loading the catalog', async () => {
        const load = vi.spyOn(schemaCatalogService, 'getAuthorizationCatalog');
        const h = harness();
        await expect(h.service.delete(42, admin, 'delete-request')).resolves.toEqual({ deleted: true });
        expect(h.transaction).toHaveBeenCalledOnce();
        expect(h.createAccess).toHaveBeenCalledWith(h.executor);
        expect(h.createRepository).toHaveBeenCalledWith(h.executor);
        expect(h.createRepository).toHaveBeenCalledOnce();
        expect(h.repo.getForDeletion).toHaveBeenCalledWith(42);
        expect(h.repo.hasMenuReferences).toHaveBeenCalledWith(42);
        expect(h.repo.delete).toHaveBeenCalledWith(42);
        expect(h.repo.appendAudit).toHaveBeenCalledWith(
            42, 'delete', admin.userId, { ...pageData(), pageId: 42, revision: 1 }, null, 'delete-request',
        );
        expect(h.repo.delete.mock.invocationCallOrder[0]).toBeLessThan(h.repo.appendAudit.mock.invocationCallOrder[0]);
        expect(load).not.toHaveBeenCalled();
        expect(h.repo.get).not.toHaveBeenCalled();
        expect(h.repo.update).not.toHaveBeenCalled();
    });

    it('rejects non-admins before opening a transaction', async () => {
        const h = harness();
        await expect(h.service.delete(42, manager)).rejects.toMatchObject({ status: 403 });
        expect(h.transaction).not.toHaveBeenCalled();
        expect(h.repo.delete).not.toHaveBeenCalled();
    });

    it('awaits administrator revalidation before reading or deleting', async () => {
        const h = harness();
        vi.mocked(h.access.isActiveSystemAdminForUpdate).mockResolvedValue(false);
        await expect(h.service.delete(42, admin)).rejects.toMatchObject({ status: 403 });
        expect(h.repo.getForDeletion).not.toHaveBeenCalled();
        expect(h.repo.delete).not.toHaveBeenCalled();
        expect(h.repo.appendAudit).not.toHaveBeenCalled();
    });

    it('returns 404 for a missing page without deleting or auditing', async () => {
        const h = harness();
        h.repo.getForDeletion.mockResolvedValue(null);
        await expect(h.service.delete(42, admin)).rejects.toMatchObject({ status: 404 });
        expect(h.repo.hasMenuReferences).not.toHaveBeenCalled();
        expect(h.repo.delete).not.toHaveBeenCalled();
        expect(h.repo.appendAudit).not.toHaveBeenCalled();
    });

    it('returns 409 when any menu item references the page', async () => {
        const h = harness();
        h.repo.hasMenuReferences.mockResolvedValue(true);
        await expect(h.service.delete(42, admin)).rejects.toMatchObject({ status: 409 });
        expect(h.repo.delete).not.toHaveBeenCalled();
        expect(h.repo.appendAudit).not.toHaveBeenCalled();
    });

    it('maps the adapter menu-reference error to a conflict without auditing', async () => {
        const h = harness();
        h.repo.delete.mockRejectedValue(new PageReferencedByMenuError(new Error('FK conflict')));
        await expect(h.service.delete(42, admin)).rejects.toMatchObject({ status: 409 });
        expect(h.repo.appendAudit).not.toHaveBeenCalled();
    });

    it('does not report success or audit when DELETE removes no row', async () => {
        const h = harness();
        h.repo.delete.mockResolvedValue(false);
        await expect(h.service.delete(42, admin)).rejects.toMatchObject({ status: 404 });
        expect(h.repo.appendAudit).not.toHaveBeenCalled();
    });

    it('can delete an obsolete config while preserving it exactly in audit', async () => {
        const h = harness();
        const previous = { ...pageData(), pageId: 42, revision: 9, config: { schemaVersion: 999, legacy: true } };
        h.repo.getForDeletion.mockResolvedValue(previous);
        await h.service.delete(42, admin);
        expect(h.repo.appendAudit).toHaveBeenCalledWith(42, 'delete', admin.userId, previous, null, null);
    });

    it.each(['getForDeletion', 'hasMenuReferences', 'delete'] as const)('preserves %s failures without writing audit', async (operation) => {
        const h = harness();
        const error = new Error('Database failed');
        h.repo[operation].mockRejectedValue(error);
        await expect(h.service.delete(42, admin)).rejects.toBe(error);
        expect(h.repo.appendAudit).not.toHaveBeenCalled();
    });

    it('keeps the transaction pending until deletion audit is complete', async () => {
        const h = harness();
        let finishAudit!: () => void;
        h.repo.appendAudit.mockReturnValue(new Promise<void>(resolve => { finishAudit = resolve; }));
        let finished = false;
        const deletion = h.service.delete(42, admin).then(result => { finished = true; return result; });
        try {
            await vi.waitFor(() => expect(h.repo.appendAudit).toHaveBeenCalledOnce());
            expect(finished).toBe(false);
        } finally {
            finishAudit();
            await deletion;
        }
    });

    it('rejects the transaction callback when deletion audit fails, allowing rollback', async () => {
        const h = harness();
        const error = new Error('Delete audit failed');
        h.repo.appendAudit.mockRejectedValue(error);
        await expect(h.service.delete(42, admin)).rejects.toBe(error);
        expect(h.repo.delete).toHaveBeenCalledOnce();
    });
});

describe('PageService.update', () => {
    beforeEach(() => {
        vi.spyOn(schemaCatalogService, 'getAuthorizationCatalog').mockResolvedValue(pageCatalog());
    });

    it('updates with the expected revision and audits complete snapshots in the write transaction', async () => {
        const h = harness();
        const previous = { ...pageData(), pageId: 42, revision: 1 };
        const data = { ...pageData(), name: 'Новые заказы', description: 'Обновлено', revision: 1 };
        h.repo.get.mockResolvedValue(previous);
        const before = structuredClone(data);
        Object.freeze(data);
        await expect(h.service.update(42, data, admin, 'request-update')).resolves.toEqual({ pageId: 42, revision: 2 });
        expect(h.createAccess).toHaveBeenCalledWith(h.executor);
        expect(h.createRepository).toHaveBeenCalledWith(h.executor);
        expect(h.repo.update).toHaveBeenCalledWith(42, before, admin.userId);
        expect(h.repo.appendAudit).toHaveBeenCalledWith(
            42, 'update', admin.userId, previous,
            { ...before, pageId: 42, revision: 2 }, 'request-update',
        );
        expect(data).toEqual(before);
        expect(previous.revision).toBe(1);
        expect(h.repo.update.mock.invocationCallOrder[0]).toBeLessThan(h.repo.appendAudit.mock.invocationCallOrder[0]);
    });

    it('loads the catalog before opening a write transaction that already holds a connection', async () => {
        const h = harness();
        await h.service.update(42, { ...pageData(), revision: 1 }, admin);
        const load = vi.mocked(schemaCatalogService.getAuthorizationCatalog);
        expect(load.mock.invocationCallOrder[0]).toBeLessThan(h.transaction.mock.invocationCallOrder[0]);
    });

    it('rejects a non-admin before accessing the catalog or database', async () => {
        const h = harness();
        await expect(h.service.update(42, { ...pageData(), revision: 1 }, manager)).rejects.toMatchObject({ status: 403 });
        expect(schemaCatalogService.getAuthorizationCatalog).not.toHaveBeenCalled();
        expect(h.transaction).not.toHaveBeenCalled();
        expect(h.repo.update).not.toHaveBeenCalled();
    });

    it('awaits the current administrator check before reading or writing the page', async () => {
        const h = harness();
        vi.mocked(h.access.isActiveSystemAdminForUpdate).mockResolvedValue(false);
        await expect(h.service.update(42, { ...pageData(), revision: 1 }, admin)).rejects.toMatchObject({ status: 403 });
        expect(h.repo.get).not.toHaveBeenCalled();
        expect(h.repo.update).not.toHaveBeenCalled();
        expect(h.repo.appendAudit).not.toHaveBeenCalled();
    });

    it('reports a missing page without updating or auditing', async () => {
        const h = harness();
        h.repo.get.mockResolvedValue(null);
        await expect(h.service.update(42, { ...pageData(), revision: 1 }, admin)).rejects.toMatchObject({ status: 404 });
        expect(h.repo.update).not.toHaveBeenCalled();
        expect(h.repo.appendAudit).not.toHaveBeenCalled();
    });

    it('rejects a stale revision discovered when reading the page', async () => {
        const h = harness();
        h.repo.get.mockResolvedValue({ ...pageData(), pageId: 42, revision: 2 });
        await expect(h.service.update(42, { ...pageData(), revision: 1 }, admin)).rejects.toMatchObject({ status: 409 });
        expect(h.repo.update).not.toHaveBeenCalled();
        expect(h.repo.appendAudit).not.toHaveBeenCalled();
    });

    it('rejects a conflict discovered by the conditional UPDATE after the initial read', async () => {
        const h = harness();
        h.repo.update.mockResolvedValue(false);
        await expect(h.service.update(42, { ...pageData(), revision: 1 }, admin)).rejects.toMatchObject({ status: 409 });
        expect(h.repo.update).toHaveBeenCalledOnce();
        expect(h.repo.appendAudit).not.toHaveBeenCalled();
    });

    it('validates replacement config against the catalog before updating', async () => {
        const h = harness();
        const data = { ...pageData(), revision: 1 };
        data.config.fields[0].fieldId = 999;
        await expect(h.service.update(42, data, admin)).rejects.toMatchObject({ status: 400 });
        expect(h.repo.update).not.toHaveBeenCalled();
        expect(h.repo.appendAudit).not.toHaveBeenCalled();
    });

    it('preserves catalog failures without writing', async () => {
        const h = harness();
        const error = new SchemaCatalogNotReadyError();
        vi.mocked(schemaCatalogService.getAuthorizationCatalog).mockRejectedValue(error);
        await expect(h.service.update(42, { ...pageData(), revision: 1 }, admin)).rejects.toBe(error);
        expect(h.repo.update).not.toHaveBeenCalled();
    });

    it('does not audit a failed UPDATE', async () => {
        const h = harness();
        const error = new Error('Update failed');
        h.repo.update.mockRejectedValue(error);
        await expect(h.service.update(42, { ...pageData(), revision: 1 }, admin)).rejects.toBe(error);
        expect(h.repo.appendAudit).not.toHaveBeenCalled();
    });

    it('keeps the transaction pending until update audit is complete', async () => {
        const h = harness();
        let finishAudit!: () => void;
        h.repo.appendAudit.mockReturnValue(new Promise<void>(resolve => { finishAudit = resolve; }));
        let finished = false;
        const update = h.service.update(42, { ...pageData(), revision: 1 }, admin).then(result => {
            finished = true;
            return result;
        });
        try {
            await vi.waitFor(() => expect(h.repo.appendAudit).toHaveBeenCalledOnce());
            expect(finished).toBe(false);
        } finally {
            finishAudit();
            await update;
        }
    });

    it('propagates an audit failure through the transaction callback', async () => {
        const h = harness();
        const error = new Error('Update audit failed');
        h.repo.appendAudit.mockRejectedValue(error);
        await expect(h.service.update(42, { ...pageData(), revision: 1 }, admin)).rejects.toBe(error);
    });
});

describe('PageService.get', () => {
    it('reads an existing page using the ordinary provider as executor', async () => {
        const h = harness();
        await expect(h.service.get(42, admin)).resolves.toEqual({ ...pageData(), pageId: 42, revision: 1 });
        expect(h.createRepository).toHaveBeenCalledWith(h.provider);
        expect(h.repo.get).toHaveBeenCalledWith(42);
        expect(h.transaction).not.toHaveBeenCalled();
        expect(h.repo.create).not.toHaveBeenCalled();
        expect(h.repo.appendAudit).not.toHaveBeenCalled();
    });

    it('rejects a non-admin before reading a page', async () => {
        const h = harness();
        await expect(h.service.get(42, manager)).rejects.toMatchObject({ status: 403 });
        expect(h.createRepository).not.toHaveBeenCalled();
        expect(h.repo.get).not.toHaveBeenCalled();
    });

    it('returns a not-found error when the repository returns null', async () => {
        const h = harness();
        h.repo.get.mockResolvedValue(null);
        await expect(h.service.get(42, admin)).rejects.toMatchObject({ status: 404 });
    });

    it('preserves database errors instead of reporting them as a missing page', async () => {
        const h = harness();
        const error = new Error('Read failed');
        h.repo.get.mockRejectedValue(error);
        await expect(h.service.get(42, admin)).rejects.toBe(error);
    });
});

describe('PageService.create: audit transaction boundary', () => {
    beforeEach(() => {
        vi.spyOn(schemaCatalogService, 'getAuthorizationCatalog').mockResolvedValue(pageCatalog());
    });

    it('audits the complete created page, including metadata and the initial revision', async () => {
        const h = harness();
        const data = { ...pageData(), description: 'Список заказов' };
        await h.service.create(data, admin, 'request-1');
        expect(h.repo.appendAudit).toHaveBeenCalledOnce();
        expect(h.repo.appendAudit).toHaveBeenCalledWith(
            42, 'create', admin.userId, null,
            { ...data, pageId: 42, revision: 1 },
            'request-1',
        );
        expect(h.repo.create.mock.invocationCallOrder[0]).toBeLessThan(h.repo.appendAudit.mock.invocationCallOrder[0]);
    });

    it('passes null to audit when there is no request ID', async () => {
        const h = harness();
        await h.service.create(pageData(), admin);
        expect(h.repo.appendAudit.mock.calls[0][5]).toBeNull();
    });

    it('keeps the transaction callback pending until audit has finished', async () => {
        const h = harness();
        let finishAudit!: () => void;
        const audit = new Promise<void>(resolve => { finishAudit = resolve; });
        h.repo.appendAudit.mockReturnValue(audit);
        let finished = false;
        const creation = h.service.create(pageData(), admin).then(result => {
            finished = true;
            return result;
        });
        try {
            await vi.waitFor(() => expect(h.repo.appendAudit).toHaveBeenCalledOnce());
            expect(finished).toBe(false);
        } finally {
            finishAudit();
            await creation;
        }
    });

    it('rejects the transaction callback on audit failure so the provider can roll back creation', async () => {
        const h = harness();
        const error = new Error('Audit insert failed');
        const audit = Promise.reject(error);
        // Prevent an unhandled rejection from the deliberately broken implementation.
        // The service must still propagate this failure through its transaction callback.
        void audit.catch(() => {});
        h.repo.appendAudit.mockReturnValue(audit);
        await expect(h.service.create(pageData(), admin)).rejects.toBe(error);
    });
});

describe('PageService.getSummaries', () => {
    it('batches cards by scope without applying pagination and preserves NULL sums', async () => {
        vi.spyOn(schemaCatalogService, 'getAuthorizationCatalog').mockResolvedValue(pageCatalog());
        const execute = vi.spyOn(queryEngineService, 'execute')
            .mockResolvedValueOnce({ rows: [{ summary_0: '9007199254740993' }], affectedRows: 1, insertId: null })
            .mockResolvedValueOnce({ rows: [{ summary_0: '0', summary_1: null }], affectedRows: 1, insertId: null });
        const h = harness();
        const page = { ...pageData(), pageId: 42, revision: 7 };
        const fieldId = page.config.fields[0].fieldId;
        page.config.search = { fields: [{ fieldId, mode: 'exact' }] };
        page.config.summaries = [
            { id: 'all', label: 'All', operation: 'count', scope: 'all' },
            { id: 'count', label: 'Count', operation: 'count', scope: 'filtered' },
            { id: 'sum', label: 'Sum', operation: 'sum', fieldId, scope: 'filtered' },
        ];
        h.repo.get.mockResolvedValue(page);
        await expect(h.service.getSummaries(42, { offset: 100, limit: 25, search: '42' }, admin)).resolves.toEqual({
            pageId: 42, revision: 7, items: [
                { id: 'all', value: '9007199254740993' }, { id: 'count', value: '0' }, { id: 'sum', value: null },
            ],
        });
        expect(execute.mock.calls[0][0]).toMatchObject({ where: undefined, limit: 1 });
        expect(execute.mock.calls[1][0]).toMatchObject({
            where: { _and: [{ _or: [{ 'orders.total': { _decimal_eq: '42' } }] }] }, limit: 1,
        });
        for (const [query] of execute.mock.calls) {
            expect(query).not.toHaveProperty('offset');
            expect(query).not.toHaveProperty('sort');
        }
    });
});
