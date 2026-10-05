"""Behavioral checks for the explicit multi-file task contract, without an upstream solution."""
import asyncio
import inspect
import re

import pytest
import falcon
import falcon.asgi
from falcon import testing


@pytest.fixture(autouse=True)
def isolated_event_loop():
    # asyncio.run clears the policy's current loop. Falcon's Python <3.11
    # synchronous test client uses that policy, so each case owns a fresh loop.
    loop = asyncio.new_event_loop()
    asyncio.set_event_loop(loop)
    yield
    loop.close()
    asyncio.set_event_loop(None)


def run(scenario):
    return asyncio.run(asyncio.wait_for(scenario, timeout=3))


def test_http_sink_compatibility():
    async def sink(req, resp, name):
        resp.text = 'http:' + name

    app = falcon.asgi.App()
    app.add_sink(sink, r'/fallback/(?P<name>[^/]+)$')
    result = testing.TestClient(app).simulate_get('/fallback/alice')
    assert result.status_code == 200
    assert result.text == 'http:alice'


def test_http_sink_is_not_called_for_websocket():
    called = []

    async def sink(req, resp):
        called.append(True)
        resp.text = 'http only'

    app = falcon.asgi.App()
    app.add_sink(sink, r'/fallback')

    async def scenario():
        async with testing.ASGIConductor(app) as client:
            with pytest.raises(falcon.WebSocketDisconnected) as exc:
                async with client.simulate_ws('/fallback'):
                    pass
            assert exc.value.code == 3404

    run(scenario())
    assert called == []


def test_websocket_sink_is_not_called_for_http():
    called = []

    async def sink(req, ws):
        called.append(True)
        await ws.accept()

    app = falcon.asgi.App()
    app.add_sink(sink, r'/fallback', ws=True)
    assert testing.TestClient(app).simulate_get('/fallback').status_code == 404
    assert called == []


@pytest.mark.parametrize('compiled', [False, True])
def test_websocket_sink_named_groups_and_last_registration(compiled):
    seen = []

    async def older(req, ws, name):
        seen.append('old')
        await ws.accept()
        await ws.send_text('old:' + name)
        assert await ws.receive_text() == 'ack'

    async def newer(req, ws, name):
        assert isinstance(ws, falcon.asgi.WebSocket)
        seen.append(name)
        await ws.accept()
        await ws.send_text('new:' + name)
        assert await ws.receive_text() == 'ack'

    prefix = r'/fallback/(?P<name>[^/]+)$'
    if compiled:
        prefix = re.compile(prefix)
    app = falcon.asgi.App()
    app.add_sink(older, prefix, ws=True)
    app.add_sink(newer, prefix, ws=True)

    async def scenario():
        async with testing.ASGIConductor(app) as client:
            async with client.simulate_ws('/fallback/alice') as ws:
                assert await ws.receive_text() == 'new:alice'
                await ws.send_text('ack')

    run(scenario())
    assert seen == ['alice']


def test_resource_route_precedes_websocket_sink():
    class Resource:
        async def on_websocket(self, req, ws, name):
            await ws.accept()
            await ws.send_text('route:' + name)
            assert await ws.receive_text() == 'ack'

    async def sink(req, ws, name):
        await ws.accept()
        await ws.send_text('sink:' + name)
        assert await ws.receive_text() == 'ack'

    app = falcon.asgi.App()
    app.add_sink(sink, r'/fallback/(?P<name>[^/]+)$', ws=True)
    app.add_route('/fallback/{name}', Resource())

    async def scenario():
        async with testing.ASGIConductor(app) as client:
            async with client.simulate_ws('/fallback/alice') as ws:
                assert await ws.receive_text() == 'route:alice'
                await ws.send_text('ack')

    run(scenario())


def test_websocket_sink_typing_protocol():
    from falcon import _typing

    protocol = getattr(_typing, 'AsgiSinkWsCallable', None)
    assert protocol is not None
    assert 'ws' in inspect.signature(protocol.__call__).parameters
