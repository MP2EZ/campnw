"""A stored Stripe customer that doesn't exist under the current key (a
test-mode customer after the switch to live, or one deleted in Stripe) gets
replaced at checkout instead of failing it."""

from __future__ import annotations

from unittest.mock import MagicMock, patch

import pytest
from stripe import InvalidRequestError

from pnw_campsites import billing


def _client(fail_first: bool, code: str = "resource_missing", param: str = "customer"):
    client = MagicMock()
    client.v1.customers.create.return_value = MagicMock(id="cus_new")
    calls = {"n": 0}

    def create_session(params):
        calls["n"] += 1
        if fail_first and calls["n"] == 1:
            raise InvalidRequestError("No such customer: 'cus_old'", param=param, code=code)
        return MagicMock(url=f"https://checkout.stripe.test/{params['customer']}")

    client.v1.checkout.sessions.create.side_effect = create_session
    return client


@pytest.fixture(autouse=True)
def _price(monkeypatch):
    monkeypatch.setenv("STRIPE_PRO_PRICE_ID", "price_x")


def test_missing_customer_is_replaced():
    client = _client(fail_first=True)
    with patch.object(billing, "_get_client", return_value=client):
        url, customer_id = billing.create_checkout_session(
            user_id=7, email="a@example.com", customer_id="cus_old",
        )
    assert customer_id == "cus_new"
    assert url.endswith("/cus_new")
    client.v1.customers.create.assert_called_once()


def test_existing_customer_is_reused():
    client = _client(fail_first=False)
    with patch.object(billing, "_get_client", return_value=client):
        _, customer_id = billing.create_checkout_session(
            user_id=7, email="a@example.com", customer_id="cus_old",
        )
    assert customer_id == "cus_old"
    client.v1.customers.create.assert_not_called()


@pytest.mark.parametrize(("code", "param"), [("parameter_invalid", "customer"), ("resource_missing", "price")])
def test_other_errors_still_fail(code, param):
    client = _client(fail_first=True, code=code, param=param)
    with (
        patch.object(billing, "_get_client", return_value=client),
        pytest.raises(InvalidRequestError),
    ):
        billing.create_checkout_session(user_id=7, email="a@example.com", customer_id="cus_old")
    client.v1.customers.create.assert_not_called()
