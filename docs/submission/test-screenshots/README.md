# Test results

All automated tests passed on November 30, 2026: 212 tests in total, with zero failures and zero skips.

| Screenshot | Suite | Tests | Command |
|---|---|---|---|
| [test_python.png](test_python.png) | Data platform and forecasting (pytest), including PostgreSQL and RabbitMQ integration tests | 116 | `TEST_DATABASE_URL=… TEST_AMQP_URL=… pytest` |
| [test_java.png](test_java.png) | Platform API (JUnit 5 with a Testcontainers PostgreSQL database) | 48 | `cd services/platform-api && mvn test` |
| [test_dashboard.png](test_dashboard.png) | Dashboard unit and component tests (Vitest) | 46 | `cd dashboard && npm test` |
| [test_e2e.png](test_e2e.png) | Dashboard end-to-end tests (Playwright, Chromium) | 2 | `cd dashboard && npm run e2e` |
| [test_lint.png](test_lint.png) | Static checks: ruff lint and format, ESLint with zero warnings | – | `ruff check . && ruff format --check .`, `cd dashboard && npm run lint` |

The Python integration tests need the local stack (`make up`) and a migrated test database; see [Tests and results](../../../README.md#tests-and-results) in the main README.

The images are the captured terminal output of each run. The Java image shows Maven's Surefire summary lines, and the dashboard image leaves out Node's `localStorage` experimental warnings.
