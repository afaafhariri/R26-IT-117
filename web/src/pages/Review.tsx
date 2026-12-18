import { Link } from 'react-router-dom';
import { projectStepPath } from '../api/projects';
import { Badge, Stat, dateStr, lkr, num, pct, qtyText, titleCase, toneFor, workItemLabel } from '../components/ui';
import type { RiskFactor, RunState } from '../types';

/* Reads only from the persisted run — no network calls. C02 and C03 keep no
 * state of their own, so this page is the only place the full picture exists. */

function Section({
  n,
  title,
  done,
  children,
  emptyHint,
}: {
  n: number;
  title: string;
  done: boolean;
  children: React.ReactNode;
  emptyHint: string;
}) {
  return (
    <details className="section card" open={done}>
      <summary>
        {n}. {title}
        {done ? <Badge tone="ok">complete</Badge> : <Badge tone="neutral">not done</Badge>}
      </summary>
      {done ? children : <p className="faint">{emptyHint}</p>}
    </details>
  );
}

/* A Gantt drawn in CSS rather than reusing step 3's frappe-gantt widget.
 * That one is an interactive SVG in a horizontally-scrolling container sized to
 * the whole programme, so on paper it is cropped to whatever happened to be in
 * view. This lays every bar out as a percentage of the project span, so it fits
 * whatever width the page gives it and prints whole. */
function ReviewGantt({ tl }: { tl: NonNullable<RunState['step3']>['timeline'] }) {
  const tasks = tl.gantt_chart_data.filter((t) => t.start_date && t.end_date);
  if (tasks.length === 0) return null;

  const ms = (d: string) => new Date(d).getTime();
  const start = Math.min(...tasks.map((t) => ms(t.start_date!)));
  const end = Math.max(...tasks.map((t) => ms(t.end_date!)));
  const span = Math.max(1, end - start);

  // critical_path uses snake_case keys ("external_work"); gantt tasks use the
  // display name ("External Work"). Normalise both before comparing.
  const key = (s: string) => s.toLowerCase().replace(/[\s_-]+/g, '');
  const critical = new Set(tl.critical_path.map(key));

  // One tick per calendar month the programme touches.
  const months: { label: string; left: number }[] = [];
  const cursor = new Date(start);
  cursor.setDate(1);
  cursor.setMonth(cursor.getMonth() + 1);
  while (cursor.getTime() < end) {
    months.push({
      label: cursor.toLocaleDateString('en-LK', { month: 'short' }),
      left: ((cursor.getTime() - start) / span) * 100,
    });
    cursor.setMonth(cursor.getMonth() + 1);
  }

  return (
    <div className="rgantt">
      <div className="rgantt-scale">
        {months.map((m) => (
          <span className="rgantt-tick" key={m.label + m.left} style={{ left: `${m.left}%` }}>
            {m.label}
          </span>
        ))}
      </div>
      {tasks.map((t) => {
        const isCritical = critical.has(key(t.task));
        const left = ((ms(t.start_date!) - start) / span) * 100;
        const width = Math.max(0.8, ((ms(t.end_date!) - ms(t.start_date!)) / span) * 100);
        return (
          <div className="rgantt-row" key={t.id}>
            <span className="rgantt-label">
              {t.task}
              {isCritical && <em>critical</em>}
            </span>
            <span className="rgantt-track">
              {months.map((m) => (
                <i className="rgantt-grid" key={m.label + m.left} style={{ left: `${m.left}%` }} />
              ))}
              <b
                className={isCritical ? 'rgantt-bar is-critical' : 'rgantt-bar'}
                style={{ left: `${left}%`, width: `${width}%` }}
              />
            </span>
            <span className="rgantt-dur">{num(t.duration_weeks)} wk</span>
          </div>
        );
      })}
      <p className="rgantt-foot faint">
        {dateStr(tasks[0].start_date)} → {dateStr(tasks[tasks.length - 1].end_date)} · red bars are
        on the critical path
      </p>
    </div>
  );
}

function hasImage(base64: string | undefined): base64 is string {
  return Boolean(base64);
}

export function Review({ run }: { run: RunState }) {
  const schema = run.step1?.buildingSchema;
  const dp = run.step1?.designPackage;
  const est = run.step2?.estimate;
  const tl = run.step3?.timeline;
  const entries = run.step4?.entries ?? [];
  const latest = entries[entries.length - 1];

  return (
    <div className="stack">
      <div className="between">
        <div>
          <h1>{run.projectName}</h1>
          <p className="muted">
            {schema?.district ?? '—'}
            {schema?.province ? `, ${schema.province}` : ''} · run{' '}
            <span className="mono">{run.runId.slice(0, 8)}</span> · updated{' '}
            {dateStr(run.updatedAt)}
          </p>
        </div>
        <button onClick={() => window.print()}>Print / Save PDF</button>
      </div>

      <div className="grid cols-4">
        <Stat
          label="Total cost"
          value={est ? lkr(est.summary.total_lkr, true) : '—'}
          hint={
            est
              ? `${lkr(est.summary.lower_bound_lkr, true)} – ${lkr(est.summary.upper_bound_lkr, true)}`
              : 'not estimated'
          }
        />
        <Stat
          label="Duration"
          value={tl ? `${num(tl.total_project_duration_weeks)} wk` : '—'}
          hint={tl?.total_project_duration_days ? `${tl.total_project_duration_days} days` : undefined}
        />
        <Stat
          label="Floor area"
          value={schema ? `${(schema.footprint_sqm * schema.floors).toFixed(0)} m²` : '—'}
          hint={schema ? `${schema.floors} floor(s)` : undefined}
        />
        <Stat
          label="Delay risk"
          value={
            latest?.prediction ? (
              <Badge tone={toneFor(latest.prediction.prediction.delay_risk)}>
                {latest.prediction.prediction.delay_risk}
              </Badge>
            ) : (
              '—'
            )
          }
          hint={
            latest?.prediction
              ? `${latest.prediction.prediction.estimated_delay_days} days`
              : 'no progress recorded'
          }
        />
      </div>

      <Section
        n={1}
        title="Design"
        done={!!schema}
        emptyHint="No design captured yet."
      >
        {schema && (
          <div className="grid cols-4">
            <Stat label="Footprint" value={`${schema.footprint_sqm} m²`} />
            <Stat label="Perimeter" value={`${schema.perimeter} m`} />
            <Stat label="Floors" value={schema.floors} />
            <Stat label="Plot area" value={`${schema.plot_area} m²`} />
            <Stat label="Finish grade" value={titleCase(schema.finish_grade)} />
            <Stat label="Roof" value={titleCase(schema.roof_type)} />
            <Stat label="Terrain" value={titleCase(schema.terrain)} />
            <Stat label="Rooms" value={schema.room_count} hint={`${schema.bathroom_count} bath`} />
          </div>
        )}

        {dp && (
          <div className="stack">
            <div>
              <h3>Plot &amp; site — from cadastral survey</h3>
              <div className="grid cols-4">
                <Stat
                  label="Land area"
                  value={`${num(dp.cadastral_data.land_area_perches)} perches`}
                  hint={`${num(dp.cadastral_data.land_area_sqft)} sqft`}
                />
                <Stat label="District" value={dp.cadastral_data.district} />
                <Stat label="Road access" value={titleCase(dp.cadastral_data.road_access_type)} />
                <Stat label="Orientation" value={titleCase(dp.cadastral_data.orientation)} />
                <Stat label="Buildable area" value={`${num(dp.buildable_zone.buildable_area_sqft)} sqft`} />
                <Stat label="Max floors" value={dp.buildable_zone.max_floors ?? '—'} />
                <Stat label="Front setback" value={`${num(dp.buildable_zone.front_setback_ft)} ft`} />
                <Stat label="Rear setback" value={`${num(dp.buildable_zone.rear_setback_ft)} ft`} />
              </div>
              {dp.buildable_zone.constraints_summary && (
                <p className="faint">{dp.buildable_zone.constraints_summary}</p>
              )}
            </div>

            <div>
              <h3>Selected floor plan</h3>
              <div className="grid cols-4">
                <Stat label="Variant" value={titleCase(dp.selected_plan.variant)} />
                <Stat label="Built area" value={`${num(dp.selected_plan.total_built_area_sqft)} sqft`} />
                <Stat label="Overall score" value={pct(dp.selected_plan.scores.overall)} />
                <Stat
                  label="Validation"
                  value={
                    <Badge tone={dp.selected_plan.validation_passed ? 'ok' : 'warn'}>
                      {dp.selected_plan.validation_passed ? 'Passed' : 'Issues found'}
                    </Badge>
                  }
                />
              </div>
              {dp.selected_plan.violations.length > 0 && (
                <p className="faint">{dp.selected_plan.violations.join('; ')}</p>
              )}
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Room</th>
                      <th className="num">Floor</th>
                      <th className="num">Size</th>
                      <th className="num">Area</th>
                    </tr>
                  </thead>
                  <tbody>
                    {dp.selected_plan.rooms.map((r, i) => (
                      <tr key={i}>
                        <td>{titleCase(r.name)}</td>
                        <td className="num">{r.floor}</td>
                        <td className="num">
                          {num(r.width_ft)} × {num(r.length_ft)} ft
                        </td>
                        <td className="num">{num(r.area_sqft)} sqft</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {hasImage(dp.visualization_assets.blueprint_2d_image_base64) && (
              <div>
                <h3>2D Blueprint</h3>
                <img
                  className="review-plan-img"
                  src={`data:image/png;base64,${dp.visualization_assets.blueprint_2d_image_base64}`}
                  alt="2D blueprint"
                />
                {dp.visualization_assets.blueprint_2d_description && (
                  <p className="faint">{dp.visualization_assets.blueprint_2d_description}</p>
                )}
              </div>
            )}

            {(hasImage(dp.visualization_assets.exterior_image_base64) ||
              hasImage(dp.visualization_assets.interior_image_base64) ||
              hasImage(dp.visualization_assets.floorplan_3d_image_base64)) && (
              <div>
                <h3>Renders</h3>
                <div className="thumb-grid">
                  {hasImage(dp.visualization_assets.exterior_image_base64) && (
                    <figure>
                      <img src={`data:image/png;base64,${dp.visualization_assets.exterior_image_base64}`} alt="Exterior" />
                      <figcaption>Exterior</figcaption>
                    </figure>
                  )}
                  {hasImage(dp.visualization_assets.interior_image_base64) && (
                    <figure>
                      <img src={`data:image/png;base64,${dp.visualization_assets.interior_image_base64}`} alt="Interior" />
                      <figcaption>Interior</figcaption>
                    </figure>
                  )}
                  {hasImage(dp.visualization_assets.floorplan_3d_image_base64) && (
                    <figure>
                      <img
                        src={`data:image/png;base64,${dp.visualization_assets.floorplan_3d_image_base64}`}
                        alt="3D floor plan"
                      />
                      <figcaption>3D Floor Plan</figcaption>
                    </figure>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {schema && !dp && (
          <p className="faint">
            This run used sample data at the design step, so there's no cadastral survey, blueprint,
            or room-level detail from the Architecture component to show here.
          </p>
        )}
      </Section>

      <Section
        n={2}
        title="Cost"
        done={!!est}
        emptyHint="No estimate produced yet."
      >
        {est && (
          <div className="stack">
            <div className="grid cols-4">
              <Stat label="Total" value={lkr(est.summary.total_lkr)} />
              <Stat label="Per m²" value={lkr(est.summary.cost_per_sqm_lkr)} />
              <Stat
                label="Direct cost"
                value={lkr(est.summary.direct_cost_lkr, true)}
                hint="measured work, before mark-ups"
              />
              <Stat
                label="Range"
                value={`${lkr(est.summary.lower_bound_lkr, true)} – ${lkr(
                  est.summary.upper_bound_lkr,
                  true,
                )}`}
                hint={`${pct(est.summary.confidence_level)} confidence · ML point ${lkr(
                  est.summary.ml_point_estimate_lkr,
                  true,
                )}`}
              />
            </div>

            <div>
              <h3>Measured work — priced bill of quantities</h3>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Item</th>
                      <th className="num">Qty</th>
                      <th className="num">Rate</th>
                      <th className="num">Line cost</th>
                    </tr>
                  </thead>
                  <tbody>
                    {Object.entries(est.trade_breakdown).map(([part, line]) => (
                      <tr key={part}>
                        <td>
                          {workItemLabel(part)}
                          {typeof line.description === 'string' && (
                            <div className="faint">{line.description}</div>
                          )}
                        </td>
                        <td className="num">{qtyText(line.quantity, line.unit)}</td>
                        <td className="num">{lkr(line.rate_lkr ?? (line.adjusted_rate_lkr as number))}</td>
                        <td className="num">{lkr(line.line_cost_lkr)}</td>
                      </tr>
                    ))}
                    <tr>
                      <td colSpan={3}>
                        <strong>Direct cost</strong>
                      </td>
                      <td className="num">
                        <strong>{lkr(est.summary.direct_cost_lkr)}</strong>
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>

            <div>
              <h3>Mark-ups and contingency</h3>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Item</th>
                      <th className="num">Rate</th>
                      <th className="num">Amount</th>
                      <th className="num">Running total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {est.contingency_breakdown.map((c) => (
                      <tr key={c.item}>
                        <td>{titleCase(c.item)}</td>
                        <td className="num">{num(c.rate_pct)}%</td>
                        <td className="num">{lkr(c.amount_lkr)}</td>
                        <td className="num faint">{lkr(c.cumulative_lkr)}</td>
                      </tr>
                    ))}
                    <tr>
                      <td colSpan={3}>
                        <strong>Total</strong>
                      </td>
                      <td className="num">
                        <strong>{lkr(est.summary.total_lkr)}</strong>
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>

            {est.risk_factors_applied.length > 0 && (
              <div>
                <h3>Risk factors applied</h3>
                <div className="table-wrap">
                  <table>
                    <tbody>
                      {est.risk_factors_applied.map((r: RiskFactor, i: number) => (
                        <tr key={i}>
                          <td>
                            {titleCase(r.factor)}
                            {r.reason && <div className="faint">{r.reason}</div>}
                          </td>
                          <td className="num" style={{ color: 'var(--danger)' }}>
                            +{num(r.added_pct)}%
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            <div>
              <h3>Top cost drivers</h3>
              <div className="table-wrap">
                <table>
                  <tbody>
                    {est.shap_top_drivers.map((d, i) => (
                      <tr key={i}>
                        <td>{titleCase(d.feature)}</td>
                        <td
                          className="num"
                          style={{
                            color: d.direction === 'increases' ? 'var(--danger)' : 'var(--ok)',
                          }}
                        >
                          {d.direction === 'increases' ? '+' : '−'}
                          {lkr(Math.abs(d.impact_lkr), true)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
            {Object.keys(run.step2?.materials ?? {}).length > 0 && (
              <div>
                <h3>Custom materials</h3>
                <div className="table-wrap">
                  <table>
                    <tbody>
                      {Object.entries(run.step2!.materials).map(([part, mat]) => (
                        <tr key={part}>
                          <td>{titleCase(part)}</td>
                          <td className="faint">{titleCase(mat)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
            <div className="faint">
              Estimate <span className="mono">{est.estimate_id.slice(0, 8)}</span> ·{' '}
              {dateStr(est.generated_at)}
            </div>
          </div>
        )}
      </Section>

      <Section
        n={3}
        title="Schedule"
        done={!!tl}
        emptyHint="No timeline predicted yet."
      >
        {tl && (() => {
          const showConfidence =
            Number.isFinite(tl.confidence_score) && tl.confidence_score !== 0.88;
          return (
          <div className="stack">
            <div className={`grid ${showConfidence ? 'cols-3' : 'cols-2'}`}>
              <Stat label="Total" value={`${num(tl.total_project_duration_weeks)} weeks`} />
              {showConfidence && <Stat label="Confidence" value={pct(tl.confidence_score)} />}
              <Stat label="Milestones" value={tl.milestones.length} />
            </div>
            <ReviewGantt tl={tl} />
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Task</th>
                    <th>Start</th>
                    <th>End</th>
                    <th className="num">Weeks</th>
                  </tr>
                </thead>
                <tbody>
                  {tl.gantt_chart_data.map((t) => (
                    <tr key={t.id}>
                      <td>{t.task}</td>
                      <td className="faint">{dateStr(t.start_date)}</td>
                      <td className="faint">{dateStr(t.end_date)}</td>
                      <td className="num">{num(t.duration_weeks)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="row">
              <span className="faint">Critical path:</span>
              {tl.critical_path.map((c) => (
                <Badge key={c} tone="danger">
                  {titleCase(c)}
                </Badge>
              ))}
            </div>
          </div>
          );
        })()}
      </Section>

      <Section
        n={4}
        title="Performance"
        done={!!run.step4?.c04ProjectId}
        emptyHint="Baseline not loaded into monitoring yet."
      >
        <div className="stack">
          <div className="faint">
            Monitoring project <span className="mono">#{run.step4?.c04ProjectId}</span>
          </div>
          {entries.length === 0 ? (
            <p className="faint">
              Baseline loaded, but no site progress recorded — so the delay model has not run.{' '}
              <Link to={projectStepPath(run.runId, 4)}>Record progress</Link>.
            </p>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Phase</th>
                    <th className="num">Actual</th>
                    <th className="num">SPI</th>
                    <th>Risk</th>
                    <th className="num">Delay</th>
                  </tr>
                </thead>
                <tbody>
                  {entries.map((e, i) => (
                    <tr key={i}>
                      <td>{e.phaseLabel}</td>
                      <td className="num">{num(e.actualPercent)}%</td>
                      <td className="num">{num(e.spi.spi_value, 2)}</td>
                      <td>
                        {e.prediction ? (
                          <Badge tone={toneFor(e.prediction.prediction.delay_risk)}>
                            {e.prediction.prediction.delay_risk}
                          </Badge>
                        ) : (
                          <Badge tone={toneFor(e.spi.alert_level)}>{e.spi.alert_level}</Badge>
                        )}
                      </td>
                      <td className="num">
                        {e.prediction ? `${e.prediction.prediction.estimated_delay_days} d` : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {latest?.prediction?.recommendation?.explanation && (
            <div>
              <h3>Latest recommendation</h3>
              <p className="muted">{latest.prediction.recommendation.explanation}</p>
            </div>
          )}
        </div>
      </Section>

      <div className="footer-nav">
        <button onClick={() => window.history.back()}>← Back</button>
        <Link to={projectStepPath(run.runId, 1)}>
          <button className="ghost">Edit design</button>
        </Link>
      </div>
    </div>
  );
}
