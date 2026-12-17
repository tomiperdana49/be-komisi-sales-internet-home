import { AppDatabase } from "./lib/app-database";
import { CommissionSimulationService } from "./service/commission-simulation.service";
import { CommissionSimulationController } from "./controller/commission-simulation.controller";
import { BillingDatabase } from "./lib/billing-database";
import { GoogleSheetsClient } from "./lib/google-sheets-client";
import { NusaworkClient } from "./lib/nusawork-client";

import { EmployeeRepository } from "./repository/employee.repository";
import { SnapshotRepository } from "./repository/snapshot.repository";
import { ServiceCatalogRepository } from "./repository/service-catalog.repository";
import { NewCustomerRepository } from "./repository/new-customer.repository";
import { OldCustomerRepository } from "./repository/old-customer.repository";
import { FeedbackRepository } from "./repository/feedback.repository";
import { ChurnRepository } from "./repository/churn.repository";
import { ConsistencyBonusRepository } from "./repository/consistency-bonus.repository";
import { CommissionRuleRepository } from "./repository/commission-rule.repository";
import { PeriodClosingRepository } from "./repository/period-closing.repository";
import { TargetOverrideRepository } from "./repository/target-override.repository";
import { AdminAccessRepository } from "./repository/admin-access.repository";
import { TestimonialRepository } from "./repository/testimonial.repository";
import { PeriodSyncRepository } from "./repository/period-sync.repository";

import { EmployeeService } from "./service/employee.service";
import { SnapshotService } from "./service/snapshot.service";
import { ServiceCatalogService } from "./service/service-catalog.service";
import { NewCustomerService } from "./service/new-customer.service";
import { OldCustomerService } from "./service/old-customer.service";
import { NusaworkService } from "./service/nusawork.service";
import { AuthService } from "./service/auth.service";
import { FeedbackService } from "./service/feedback.service";
import { ChurnService } from "./service/churn.service";
import { ConsistencyBonusService } from "./service/consistency-bonus.service";
import { CommissionService } from "./service/commission.service";
import { CommissionRuleService } from "./service/commission-rule.service";
import { SdrCommissionRuleService } from "./service/sdr-commission-rule.service";
import type { SdrCommissionRules } from "./interface/commission-rules.interface";
import { PeriodClosingService } from "./service/period-closing.service";
import { TargetOverrideService } from "./service/target-override.service";
import { AdminAccessService } from "./service/admin-access.service";
import { TestimonialService } from "./service/testimonial.service";
import { PeriodSyncService } from "./service/period-sync.service";

import { TvController } from "./controller/tv.controller";
import { PhotoCutoutService } from "./service/photo-cutout.service";
import { HealthController } from "./controller/health.controller";
import { EmployeeController } from "./controller/employee.controller";
import { AuthController } from "./controller/auth.controller";
import { FeedbackController } from "./controller/feedback.controller";
import { CommissionController } from "./controller/commission.controller";
import { SummaryController } from "./controller/summary.controller";
import { CommissionRuleController } from "./controller/commission-rule.controller";
import { TargetOverrideController } from "./controller/target-override.controller";
import { AdminAccessController } from "./controller/admin-access.controller";
import { TestimonialController } from "./controller/testimonial.controller";

/**
 * Composition root: the one place the full dependency graph gets wired
 * together via constructor injection. Every other module should receive
 * its dependencies from here rather than constructing its own — that's
 * what makes each class swappable/testable in isolation.
 */
class Container {
  // Infra clients
  readonly appDatabase = new AppDatabase();
  readonly billingDatabase = new BillingDatabase();
  readonly sheetsClient = new GoogleSheetsClient();

  // Repositories
  readonly employeeRepository = new EmployeeRepository(this.appDatabase);
  readonly snapshotRepository = new SnapshotRepository(this.appDatabase);
  readonly serviceCatalogRepository = new ServiceCatalogRepository(this.billingDatabase);
  readonly newCustomerRepository = new NewCustomerRepository(
    this.billingDatabase,
    this.sheetsClient,
  );
  readonly oldCustomerRepository = new OldCustomerRepository(
    this.billingDatabase,
    this.sheetsClient,
  );
  readonly nusaworkClient = new NusaworkClient();
  readonly feedbackRepository = new FeedbackRepository();
  readonly churnRepository = new ChurnRepository(this.billingDatabase, this.appDatabase);
  readonly consistencyBonusRepository = new ConsistencyBonusRepository(this.appDatabase);
  readonly periodClosingRepository = new PeriodClosingRepository(this.appDatabase);
  readonly commissionRuleRepository = new CommissionRuleRepository(this.appDatabase);
  readonly sdrCommissionRuleRepository = new CommissionRuleRepository<SdrCommissionRules>(this.appDatabase, "sdr_commission_rule_set");
  readonly targetOverrideRepository = new TargetOverrideRepository(this.appDatabase);
  readonly adminAccessRepository = new AdminAccessRepository(this.appDatabase);
  readonly testimonialRepository = new TestimonialRepository(this.appDatabase);

  // Services
  readonly employeeService = new EmployeeService(this.employeeRepository, this.adminAccessRepository);
  readonly snapshotService = new SnapshotService();
  readonly serviceCatalogService = new ServiceCatalogService(this.serviceCatalogRepository);
  readonly newCustomerService = new NewCustomerService(
    this.newCustomerRepository,
    this.employeeService,
    this.serviceCatalogService,
    this.snapshotService,
    () => this.periodClosingService.list(),
  );
  readonly oldCustomerService = new OldCustomerService(
    this.oldCustomerRepository,
    this.employeeService,
    this.serviceCatalogService,
    this.snapshotService,
  );
  readonly nusaworkService = new NusaworkService(this.nusaworkClient);
  readonly adminAccessService = new AdminAccessService(this.adminAccessRepository, this.employeeService, this.nusaworkService);
  readonly authService = new AuthService();
  readonly testimonialService = new TestimonialService(this.testimonialRepository, this.employeeService, this.sheetsClient);
  readonly feedbackService = new FeedbackService(this.feedbackRepository);
  readonly churnService = new ChurnService(this.churnRepository);
  readonly consistencyBonusService = new ConsistencyBonusService(this.consistencyBonusRepository);
  readonly periodClosingService = new PeriodClosingService(this.periodClosingRepository);
  readonly commissionRuleService = new CommissionRuleService(this.commissionRuleRepository, this.employeeService);
  readonly sdrCommissionRuleService = new SdrCommissionRuleService(this.sdrCommissionRuleRepository, this.employeeService);
  readonly targetOverrideService = new TargetOverrideService(
    this.targetOverrideRepository,
    this.employeeService,
    this.periodClosingService,
  );
  readonly commissionService = new CommissionService(
    this.snapshotRepository,
    this.churnService,
    this.employeeService,
    this.consistencyBonusService,
    this.commissionRuleService,
    this.targetOverrideService,
    this.sdrCommissionRuleService,
    this.testimonialRepository,
  );
  readonly periodSyncService = new PeriodSyncService({
    appDatabase: this.appDatabase,
    repository: new PeriodSyncRepository(this.appDatabase),
    newCustomerService: this.newCustomerService,
    oldCustomerService: this.oldCustomerService,
    churnService: this.churnService,
    employeeService: this.employeeService,
    nusaworkService: this.nusaworkService,
    adminAccessRepository: this.adminAccessRepository,
    snapshotRepository: this.snapshotRepository,
    commissionRuleService: this.commissionRuleService,
    sdrCommissionRuleService: this.sdrCommissionRuleService,
    commissionService: this.commissionService,
    periodClosingService: this.periodClosingService,
  });

  // Controllers
  readonly healthController = new HealthController();
  readonly commissionSimulationController = new CommissionSimulationController(new CommissionSimulationService());
  readonly tvController = new TvController(this.commissionService, this.periodClosingService, new PhotoCutoutService());
  readonly employeeController = new EmployeeController(this.employeeService);
  readonly authController = new AuthController(this.authService, this.employeeService);
  readonly feedbackController = new FeedbackController(this.feedbackService, this.employeeService);
  readonly commissionController = new CommissionController(this.commissionService, this.periodClosingService);
  readonly summaryController = new SummaryController(
    this.commissionService,
    this.churnService,
    this.employeeService,
    this.consistencyBonusService,
    this.periodClosingService,
    this.commissionRuleService,
    this.periodSyncService,
  );
  readonly commissionRuleController = new CommissionRuleController(
    this.commissionRuleService,
    this.commissionService,
  );
  readonly sdrCommissionRuleController = new CommissionRuleController(
    this.sdrCommissionRuleService,
    this.commissionService,
  );
  readonly targetOverrideController = new TargetOverrideController(
    this.targetOverrideService,
    this.employeeService,
    this.commissionRuleService,
  );
  readonly adminAccessController = new AdminAccessController(this.adminAccessService, this.employeeService);
  readonly testimonialController = new TestimonialController(this.testimonialService, this.employeeService, this.periodClosingService);

  /** Closes every open DB connection pool — call before a job/process exits. */
  async closeConnections(): Promise<void> {
    await Promise.all([this.appDatabase.close(), this.billingDatabase.close()]);
  }
}

export const container = new Container();
