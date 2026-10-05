"""Held-out checks derived from the task's public reproducer; not an upstream patch."""
import datetime

import pytest
from freezegun import freeze_time

FROZEN = datetime.datetime(2025, 8, 1, 12, 0, 0)


@pytest.mark.parametrize("func", ("a", "b"))
@freeze_time(FROZEN)
def test_func_keyword(func):
    assert func in ("a", "b")
    assert datetime.datetime.now() == FROZEN


@pytest.mark.parametrize("arg", ("a", "b"))
@freeze_time(FROZEN)
def test_control_keyword(arg):
    assert arg in ("a", "b")
    assert datetime.datetime.now() == FROZEN


@pytest.mark.parametrize("func", ("a", "b"))
@freeze_time(FROZEN, as_kwarg="clock")
def test_func_with_clock_injection(func, clock=None):
    assert func in ("a", "b")
    assert clock() == FROZEN
