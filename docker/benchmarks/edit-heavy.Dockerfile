ARG PI_BASE_IMAGE=incremental-compaction/pi:1.10.0
FROM ${PI_BASE_IMAGE}
USER root
RUN apt-get update && apt-get install -y --no-install-recommends python3-venv \
 && rm -rf /var/lib/apt/lists/*
RUN python3 -m venv /opt/uv-venv \
 && /opt/uv-venv/bin/pip install --no-cache-dir uv==0.8.22
ENV UV_PYTHON_INSTALL_DIR=/opt/benchmark-python
RUN /opt/uv-venv/bin/uv python install 3.9.23 \
 && /opt/uv-venv/bin/uv venv --python 3.9.23 /opt/edit-heavy-venv
COPY runner/benchmarks/edit-heavy-requirements.txt /opt/benchmark-requirements.txt
RUN /opt/uv-venv/bin/uv pip install --python /opt/edit-heavy-venv/bin/python -r /opt/benchmark-requirements.txt
ENV PATH="/opt/edit-heavy-venv/bin:${PATH}" PYTHONDONTWRITEBYTECODE=1
USER node
