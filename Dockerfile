FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY backend.py mqtt_simulator.py ./
COPY dashboard ./dashboard
EXPOSE 5000
# HTTPS directly in gunicorn; 1 worker so there is only one MQTT subscriber
CMD ["gunicorn", "--workers", "1", "--threads", "4", "--bind", "0.0.0.0:5000", \
     "--certfile", "/app/certs/api.crt", "--keyfile", "/app/certs/api.key", "backend:app"]
