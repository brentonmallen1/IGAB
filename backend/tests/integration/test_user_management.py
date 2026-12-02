"""User administration: admin-only mutations, the env-admin's special status,
and the global-surface gates (settings writes, backups) that go live the
moment a second user exists."""

from igab.config import settings as app_settings

from .factories import create_user
from .test_budget_membership import as_user


class TestUserEndpoints:
    async def test_any_user_can_list_users(self, db_session, api_client):
        plain = await create_user(db_session)
        with as_user(plain):
            resp = await api_client.get("/api/v1/users")
            assert resp.status_code == 200
            assert any(u["id"] == str(plain.id) for u in resp.json())

    async def test_non_admin_cannot_create_or_edit_users(self, db_session, api_client):
        plain = await create_user(db_session)
        with as_user(plain):
            create = await api_client.post(
                "/api/v1/users",
                json={"email": "new@example.com", "password": "longenough"},
            )
            assert create.status_code == 403
            edit = await api_client.patch(
                f"/api/v1/users/{plain.id}", json={"display_name": "Sneaky"}
            )
            assert edit.status_code == 403

    async def test_admin_creates_and_edits_users(self, db_session, api_client):
        created = await api_client.post(
            "/api/v1/users",
            json={"email": "partner@example.com", "password": "longenough", "display_name": "P"},
        )
        assert created.status_code == 201, created.text
        uid = created.json()["id"]

        dup = await api_client.post(
            "/api/v1/users", json={"email": "partner@example.com", "password": "longenough"}
        )
        assert dup.status_code == 409

        edited = await api_client.patch(
            f"/api/v1/users/{uid}", json={"display_name": "Partner", "is_active": False}
        )
        assert edited.status_code == 200
        assert edited.json()["display_name"] == "Partner"
        assert edited.json()["is_active"] is False

    async def test_admin_cannot_deactivate_self(self, db_session, api_client):
        me = api_client.test_user
        resp = await api_client.patch(f"/api/v1/users/{me.id}", json={"is_active": False})
        assert resp.status_code == 400

    async def test_admin_grants_and_removes_admin_rights(self, db_session, api_client):
        partner = await create_user(db_session)
        granted = await api_client.patch(f"/api/v1/users/{partner.id}", json={"is_admin": True})
        assert granted.status_code == 200, granted.text
        assert granted.json()["is_admin"] is True
        # The rights are real, not a label: the new admin can now edit users.
        other = await create_user(db_session)
        with as_user(partner):
            edit = await api_client.patch(f"/api/v1/users/{other.id}", json={"display_name": "O"})
            assert edit.status_code == 200

        removed = await api_client.patch(f"/api/v1/users/{partner.id}", json={"is_admin": False})
        assert removed.json()["is_admin"] is False
        with as_user(partner):
            edit = await api_client.patch(f"/api/v1/users/{other.id}", json={"display_name": "X"})
            assert edit.status_code == 403

    async def test_non_admin_cannot_make_themself_an_admin(self, db_session, api_client):
        plain = await create_user(db_session)
        with as_user(plain):
            resp = await api_client.patch(f"/api/v1/users/{plain.id}", json={"is_admin": True})
            assert resp.status_code == 403
        await db_session.refresh(plain)
        assert plain.is_admin is False

    async def test_admin_cannot_remove_their_own_admin_rights(self, db_session, api_client):
        """Whoever makes the change stays an admin, so the last one cannot go."""
        me = api_client.test_user
        resp = await api_client.patch(f"/api/v1/users/{me.id}", json={"is_admin": False})
        assert resp.status_code == 400
        await db_session.refresh(me)
        assert me.is_admin is True

    async def test_an_edit_that_leaves_admin_rights_alone_is_not_refused(
        self, db_session, api_client
    ):
        """Renaming yourself sends no change of rights, and restating the
        rights you already have is not a change either."""
        me = api_client.test_user
        resp = await api_client.patch(
            f"/api/v1/users/{me.id}", json={"display_name": "Me", "is_admin": True}
        )
        assert resp.status_code == 200

    async def test_a_deactivated_account_is_reactivated_before_its_rights_change(
        self, db_session, api_client
    ):
        partner = await create_user(db_session)
        await api_client.patch(f"/api/v1/users/{partner.id}", json={"is_active": False})
        resp = await api_client.patch(f"/api/v1/users/{partner.id}", json={"is_admin": True})
        assert resp.status_code == 400
        assert "Reactivate" in resp.json()["detail"]

    async def test_the_list_says_whose_admin_rights_can_be_changed(
        self, db_session, api_client, monkeypatch
    ):
        """Served, so the panel offers exactly what the server will accept."""
        me = api_client.test_user
        partner = await create_user(db_session)
        gone = await create_user(db_session)
        gone.is_active = False
        env_admin = await create_user(db_session, email="root@test.local", is_admin=True)
        await db_session.flush()
        monkeypatch.setattr(app_settings, "ADMIN_EMAIL", "root@test.local")

        offered = {
            u["id"]: u["can_change_admin"] for u in (await api_client.get("/api/v1/users")).json()
        }
        assert offered[str(partner.id)] is True
        assert offered[str(me.id)] is False
        assert offered[str(gone.id)] is False
        assert offered[str(env_admin.id)] is False
        # Every "no" above is one the server would refuse.
        for user in (me, gone, env_admin):
            flipped = {"is_admin": not user.is_admin}
            resp = await api_client.patch(f"/api/v1/users/{user.id}", json=flipped)
            assert resp.status_code == 400

        # And nobody who is not an admin is offered anything.
        with as_user(partner):
            seen = (await api_client.get("/api/v1/users")).json()
        assert not any(u["can_change_admin"] for u in seen)

    async def test_the_env_admin_cannot_be_demoted(self, db_session, api_client, monkeypatch):
        env_admin = await create_user(db_session, email="root@test.local", is_admin=True)
        monkeypatch.setattr(app_settings, "ADMIN_EMAIL", "root@test.local")
        resp = await api_client.patch(f"/api/v1/users/{env_admin.id}", json={"is_admin": False})
        assert resp.status_code == 400
        await db_session.refresh(env_admin)
        assert env_admin.is_admin is True

    async def test_env_admin_account_is_protected(self, db_session, api_client, monkeypatch):
        env_admin = await create_user(db_session, email="root@test.local", is_admin=True)
        monkeypatch.setattr(app_settings, "ADMIN_EMAIL", "root@test.local")

        deact = await api_client.patch(f"/api/v1/users/{env_admin.id}", json={"is_active": False})
        assert deact.status_code == 400
        reset = await api_client.patch(
            f"/api/v1/users/{env_admin.id}", json={"password": "newpassword"}
        )
        assert reset.status_code == 400
        assert "ADMIN_PASSWORD" in reset.json()["detail"]

        # The listing tells the UI which account is env-managed
        listing = await api_client.get("/api/v1/users")
        flags = {u["email"]: u["is_env_admin"] for u in listing.json()}
        assert flags["root@test.local"] is True
        assert all(v is False for e, v in flags.items() if e != "root@test.local")

    async def test_short_password_rejected(self, db_session, api_client):
        resp = await api_client.post(
            "/api/v1/users", json={"email": "s@example.com", "password": "short"}
        )
        assert resp.status_code == 422


class TestGlobalSurfaceGates:
    async def test_non_admin_cannot_write_settings_or_run_backups(self, db_session, api_client):
        plain = await create_user(db_session)
        with as_user(plain):
            reads = await api_client.get("/api/v1/settings")
            assert reads.status_code == 200
            write = await api_client.put("/api/v1/settings/ollama_model", json={"value": "gemma4"})
            assert write.status_code == 403
            run = await api_client.post("/api/v1/backups/run")
            assert run.status_code == 403
            restore = await api_client.post("/api/v1/backups/restore", json={"filename": "x.dump"})
            assert restore.status_code == 403

    async def test_admin_can_still_write_settings(self, db_session, api_client):
        resp = await api_client.put("/api/v1/settings/ollama_model", json={"value": "gemma4"})
        assert resp.status_code == 200
