ARG PI_BASE=incremental-compaction/pi:1.10.0
FROM ${PI_BASE}
USER root
RUN apt-get update && apt-get install -y --no-install-recommends python3-venv && rm -rf /var/lib/apt/lists/*
RUN python3 -m venv /opt/benchmark-venv
COPY runner/benchmarks/freezegun-requirements.txt /opt/benchmark-requirements.txt
RUN /opt/benchmark-venv/bin/pip install --no-cache-dir -r /opt/benchmark-requirements.txt
ENV PATH="/opt/benchmark-venv/bin:${PATH}" PYTHONDONTWRITEBYTECODE=1
USER node
