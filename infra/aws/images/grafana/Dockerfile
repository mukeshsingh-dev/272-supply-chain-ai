# Build from the repository root. Same dashboards as compose; AWS datasources.
FROM grafana/grafana:11.4.0
COPY monitoring/grafana/provisioning/dashboards /etc/grafana/provisioning/dashboards
COPY infra/aws/images/grafana/datasources.yml /etc/grafana/provisioning/datasources/datasources.yml
COPY monitoring/grafana/dashboards /var/lib/grafana/dashboards

# Open the operations dashboard instead of the Grafana welcome page.
ENV GF_DASHBOARDS_DEFAULT_HOME_DASHBOARD_PATH=/var/lib/grafana/dashboards/supply-chain.json
