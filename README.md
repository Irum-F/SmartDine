# SmartDine

QR-code ordering for restaurants, built and run on AWS ECS with Terraform. Guests at a table scan one QR code, join a shared cart, order, split the bill and play short games while they wait. The kitchen and waiters see everything live.

![App Build](https://github.com/Irum-F/SmartDine/actions/workflows/app-build.yml/badge.svg)
![Terraform checks](https://github.com/Irum-F/SmartDine/actions/workflows/terraform-checks.yml/badge.svg)

## Demo

<!-- TODO: link the demo video (unlisted YouTube or LinkedIn) -->
**Live site:** https://smartdine.lab.irum.dev, over HTTPS with ACM certificates on CloudFront and the load balancer. To keep costs near zero, the AWS stack is created on demand with Terraform and destroyed after each session (see [Cost decisions](#cost-decisions)), so the link may be offline. The demo video shows it running.

## Features

| For | What it does |
|---|---|
| **Guests** | Scan the table's QR code, join with a name and avatar, add dishes to one **shared table cart**, send the order once (even if two people tap Send together), **split the bill** by what each person ordered or evenly, mark "I've paid", call staff or ask for water |
| **The table** | Four 85-second **table games** that unlock after the first order (Food Trivia, Guess the Price, Who Ordered It?, Who Would…?), and a shareable **recap card** when the visit ends |
| **Waiters** | A live floor screen of every table, the open orders, who owes what, closing a table with the payment method, and sending each guest a **WhatsApp bill copy** from the restaurant's own number |
| **Kitchen** | A live ticket screen: new → cooking → ready |
| **Owners** | Menu, photos, staff and tables, a games on/off switch, a sold-out toggle, busy mode, an audit log and a **daily email report** (revenue, tables, payment methods, top dishes, busiest hour) |

## Architecture

```mermaid
flowchart TB
  users["Guests, waiters and kitchen<br/>phones and tablets"]

  subgraph global["AWS global"]
    r53["Route 53<br/>smartdine.lab.irum.dev"]
    cf["CloudFront<br/>ACM certificate in us-east-1"]
    hc["Route 53 health check<br/>3 regions"]
  end

  subgraph region["AWS ap-south-1 (Mumbai)"]
    subgraph vpc["VPC across 2 Availability Zones"]
      subgraph public["Public subnets"]
        alb["Application Load Balancer<br/>HTTPS with ACM"]
        nat["NAT gateway"]
      end
      subgraph private["Private subnets"]
        fe["ECS Fargate: frontend<br/>Next.js, 2 to 4 tasks"]
        api["ECS Fargate: API<br/>Express + Socket.IO, 2 to 4 tasks"]
        worker["ECS Fargate: notifier<br/>daily reports"]
        redis[("ElastiCache Valkey<br/>Multi-AZ, TLS")]
      end
      s3ep["S3 gateway endpoint"]
    end
    ecr["ECR<br/>3 image repositories"]
    secrets["Secrets Manager<br/>and SSM parameters"]
    sqs["SQS queue<br/>and dead-letter queue"]
    sched["EventBridge Scheduler<br/>hourly"]
    ses["SES<br/>report emails"]
    media[("S3 media bucket")]
    alarms["CloudWatch alarms<br/>to SNS email"]
  end

  atlas[("MongoDB Atlas")]
  gha["GitHub Actions<br/>OIDC, no stored AWS keys"]

  users --> r53 --> cf
  cf -->|"pages, /api, /socket.io"| alb
  cf -->|"/media"| media
  alb --> fe
  alb --> api
  api <--> redis
  api --> sqs
  sched --> sqs --> worker
  worker --> ses
  api --> nat
  worker --> nat
  nat --> atlas
  api --> s3ep --> media
  ecr -.->|"image pulls through the S3 endpoint"| api
  secrets -.-> api
  hc -.-> cf
  gha -->|"build and push"| ecr
  gha -->|"terraform apply"| region
```

**Scopes:**

| Scope | What lives there | Why |
|---|---|---|
| **Global** | CloudFront, its ACM certificate (which CloudFront requires in us-east-1), Route 53, the health check | Served from edge locations close to guests |
| **Region (ap-south-1)** | Everything else: VPC, ALB, ECS, ElastiCache, ECR, SQS, SES, S3, secrets, alarms | Close to restaurants in India |
| **VPC, public subnets** | The load balancer and the NAT gateway | The only parts reachable from, or reaching out to, the internet |
| **VPC, private subnets** | Every ECS task and Redis | No public IPs. The ALB only accepts CloudFront's IP ranges plus a secret header, so it can't be reached directly |
| **Outside AWS** | MongoDB Atlas (free tier), GitHub Actions | Atlas's allowlist contains only the NAT's IP |

**How an order flows:** a guest's phone loads the app through CloudFront, which forwards it to the ALB and then to the frontend. `/api` requests go to the API, which writes to MongoDB. A Socket.IO event is published through Redis, so whichever API task the kitchen screen is connected to delivers it instantly.

## Infrastructure as code

- **Two Terraform stacks:**
  - `infra/bootstrap` holds things that must survive a full teardown: the state bucket, ECR repositories, the GitHub OIDC roles, secrets, the media bucket, the SES identity and the alert topics. It uses local state, backed up outside the repo.
  - `infra/envs/prod` is everything else, using a **remote S3 backend with native lockfile locking** (`use_lockfile`).
- **Modules:** <!-- TODO: list your modules from infra/modules, e.g. vpc, acm, alb, ecs-cluster, ecs-service, ecs-worker, redis, queue -->
- **No hardcoded secrets:** database, JWT and Redis credentials live in Secrets Manager and are injected into tasks at start. GitHub Actions uses OIDC, with no AWS keys stored anywhere.

## CI/CD pipelines

| Workflow | Trigger | What it does |
|---|---|---|
| **App Build** | Pull requests and `main` | Tests (API, frontend, notifier), builds images, Trivy scan, pushes to ECR, records the image tag in SSM, deploys to ECS |
| **Terraform checks** | Every pull request | `fmt` and `validate` for both stacks, with no AWS access |
| **Terraform plan** | Pull requests | A plan using a **read-only** role that only pull requests can assume |
| **Terraform apply** | Manual, approved | Applies prod through the `production` environment, which requires approval |
| **Terraform destroy** | Manual, approved | Tears prod down |

<!-- TODO: screenshots of a green App Build run, a Terraform apply with its approval, and a destroy (docs/images/…) -->

## Security

- Every third-party GitHub Action is **pinned to a commit SHA**, and Dependabot proposes weekly updates for Actions, npm, Docker base images and Terraform providers.
- **Two OIDC roles:**
  - Pull requests get a read-only plan role.
  - The deploy role trusts only `main` and the approved `production` environment, matched on the repository's **permanent IDs**, so a re-created repository with the same name can't use it.
- CloudFront → ALB is locked down with CloudFront's managed prefix list and a secret origin header. The ALB's default answer is 403.
- Uploaded photos have their real file type checked, are resized to WebP, and have EXIF (including GPS) stripped.
- Guest phone numbers are only kept with consent, and are deleted when the table closes.
- Logs redact cookies, auth headers and phone numbers.

## Reliability

- **Autoscaling:** the API and frontend scale from 2 to 4 tasks on CPU. Not on request count, because the database is the bottleneck, and more tasks would only add more database connections.
- **Email alarms** for: no healthy tasks, 5xx bursts, slow API (p95 over 1 s), CPU high after scaling, report messages in the dead-letter queue, and the site being unreachable from outside AWS (Route 53, checked from 3 regions).
- **Public status page** at `/status`, showing the API, the database and live updates.
- **Failure tests:** stopping an API task mid-dinner, a Redis failover, a deploy under load, stopping the report worker. <!-- TODO: one line per test with what you observed -->

## Load testing

k6 simulates whole dinners over live WebSockets: 4 guests per table join, share a cart, tap Send at the same moment and play a game.

| Tables (guests) | Table update p95 | Send order p95 | Failed requests | Duplicate orders |
|---|---|---|---|---|
| 10 (40), before | 2.92 s | 2.03 s | 0.35% | 0 |
| 25 (100), before | 6.96 s | 11.02 s | 1.1% | 0 |
| 50 (200), before | 13.01 s | 22.52 s | 1.6% | 2* |
| **10 (40), after** | **1.87 s** | **0.09 s** | **0.09%** | **0** |
| 25 (100), after | <!-- TODO deploy day --> | | | |
| 50 (200), after | <!-- TODO deploy day --> | | | |

\* At 50 tables, requests took 10–20 seconds, so some "add to cart" requests finished after Send. Those late lines became a second order, which is correct behaviour.

**What I found:**
- **ECS wasn't the bottleneck.** The API stayed below about 28% CPU.
- **The database was.** Response times clustered at exactly 1 s and 2 s, which is MongoDB Atlas free tier's throttling (100 operations per second, with one-second cooldowns).
- **The fix:** every cart change used to make all 4 phones reload the table, about 32 queries for one tap. Now the server builds the table's state **once**, waits 300 ms to combine bursts of changes, and broadcasts it. That's about 6 queries per change.
- **The next step** would be the paid Atlas tier, or caching menus in Redis.

## Cost decisions

- **The stack runs on demand.** The NAT gateway, ALB, Multi-AZ Redis and Fargate bill every hour whether anyone uses them or not, roughly ₹15–20 an hour all together. Development runs locally with Docker Compose. AWS is created with one approved Terraform apply and destroyed the same day.
- **A free S3 gateway endpoint** keeps image pulls and photo traffic off the NAT gateway.
- **No interface endpoints:** at this traffic they'd cost about $90 a month to save about $2.
- **ECR keeps the 15 newest images per repository.** An AWS Budget with email alerts catches anything left running.

## Running it locally

Needs Docker (Docker Desktop, or Docker Engine in WSL).

```sh
cp local/api.env.example local/api.env      # then set JWT_SECRET, e.g. with: openssl rand -base64 48
docker compose up -d --build
docker compose run --rm api npm run seed    # local database only; prints the staff PINs
```
Open http://localhost:8080. Caddy routes `/api` and `/socket.io` to the API and everything else to the frontend, the same way the ALB does. MongoDB and Valkey run locally. Photos and emails need AWS, so locally reports are printed in the notifier's logs.

Tests: `npm test` in `app/api`, `app/frontend` and `app/notifier`.

## Project structure

```
.
├── app
│   ├── api
│   │   ├── scripts
│   │   ├── src
│   │   ├── test
│   │   └── tools
│   ├── frontend
│   │   ├── app
│   │   ├── components
│   │   ├── lib
│   │   ├── public
│   │   └── test
│   └── notifier
│       ├── src
│       └── test
├── infra
│   ├── bootstrap
│   ├── envs
│   │   └── prod
│   └── modules
│       ├── acm
│       ├── alb
│       ├── ecs-cluster
│       ├── ecs-service
│       ├── ecs-worker
│       ├── queue
│       ├── redis
│       └── vpc
├── local
├── ops
├── scripts
└── tools
    └── loadtest
```

## Known limitations and next steps

- The deploy role's **permissions** are still broad, because Terraform manages most of the stack. The next step is a least-privilege policy generated from CloudTrail activity using IAM Access Analyzer.
- The free database tier limits concurrency (see Load testing).
- Photos need S3, so they can't be tested in the local setup.