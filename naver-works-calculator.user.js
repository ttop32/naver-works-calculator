// ==UserScript==
// @name         Naver Works Calculator
// @namespace    http://tampermonkey.net/
// @version      0.0.23
// @description  Calculate total work remain time
// @author       K
// @match        *://*.worksmobile.com/my-space/work-statistics
// @match        *://workplace.worksmobile.com/v/my-work/work-statistics*
// @match        *://home.worksmobile.com/*
// @icon         data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==
// @grant        GM_xmlhttpRequest
// @grant        unsafeWindow
// @connect      workplace.worksmobile.com
// @license      MIT
// @run-at       document-end
// @downloadURL https://update.greasyfork.org/scripts/505884/Naver%20Works%20Calculator.user.js
// @updateURL https://update.greasyfork.org/scripts/505884/Naver%20Works%20Calculator.meta.js
// ==/UserScript==

(async function () {
    'use strict';

    /* ===============================
     * constants
     * =============================== */
    const BASE_WORK_MINUTES = 480; // 8시간
    const WORKPLACE_ORIGIN = 'https://workplace.worksmobile.com';
    const HOME_BOX_ID = 'nw-calc-home-box';

    const isHomePage = location.hostname === 'home.worksmobile.com';

    /* ===============================
     * utils
     * =============================== */
    const TOKEN_URL = `${WORKPLACE_ORIGIN}/apigw/auth-jwt/access-token`;
    const JWT_VALUE_PATH = 'URL||/{t}/{c}/{e}/||-5';
    const getWorkUrl = (fromDate, toDate) =>
        `${WORKPLACE_ORIGIN}/apigw/tca/-/r2/user/work-status?fromDate=${fromDate}&toDate=${toDate}&chkWorkingDay=N`;

    const formatTime = (totalDiff) => {
        const sign = totalDiff < 0 ? '-' : '+';
        const hours = Math.floor(Math.abs(totalDiff) / 60);
        const minutes = Math.abs(totalDiff) % 60;
        return `${sign}${hours}시간 ${minutes}분`;
    };

    // 홈 위젯용 컴팩트 포맷: 네이티브 표기(08:37)와 동일한 H:MM, 부호 포함 (+12:30)
    const formatSignedHM = (totalDiff) => {
        const sign = totalDiff < 0 ? '-' : '+';
        const abs = Math.abs(totalDiff);
        const h = Math.floor(abs / 60);
        const m = abs % 60;
        return `${sign}${h}:${String(m).padStart(2, '0')}`;
    };

    // 사용 가능한 GM xmlHttpRequest 핸들 (구형 GM_xmlhttpRequest / 신형 GM.xmlHttpRequest)
    const gmRequest =
        (typeof GM_xmlhttpRequest === 'function') ? GM_xmlhttpRequest :
        (typeof GM !== 'undefined' && GM && typeof GM.xmlHttpRequest === 'function')
            ? GM.xmlHttpRequest.bind(GM)
            : null;

    // Cross-origin friendly GET → JSON.
    // GM_xmlhttpRequest 가 있으면 사용(CORS 우회 + 대상 도메인 쿠키 전송).
    // 없으면 same-origin 전용 fetch 로 폴백 (work-statistics 페이지에서만 유효).
    const getText = (url, headers = {}) => new Promise((resolve, reject) => {
        if (gmRequest) {
            gmRequest({
                method: 'GET',
                url,
                withCredentials: true,
                headers: { Referer: `${WORKPLACE_ORIGIN}/v/my-work/work-statistics`, ...headers },
                onload: (res) => {
                    if (res.status < 200 || res.status >= 300) {
                        reject(new Error(`HTTP ${res.status}`));
                        return;
                    }
                    resolve(res.responseText);
                },
                onerror: () => reject(new Error('GM xmlHttpRequest 네트워크 오류')),
            });
        } else {
            fetch(url, { credentials: 'include', headers })
                .then(r => {
                    if (!r.ok) throw new Error(`HTTP ${r.status}`);
                    return r.text();
                })
                .then(resolve)
                .catch(reject);
        }
    });

    /* ===============================
     * data
     * =============================== */
    const parseWorkTimes = (data) =>
        (data.data || data).list
            .filter(item =>
                item.sumWorkTime &&
                item.sumWorkTime !== '0000' &&
                item.checkYmd !== 'TOTAL'
            )
            .map(item => {
                const hours = parseInt(item.sumWorkTime.substring(0, 2), 10);
                const minutes = parseInt(item.sumWorkTime.substring(2, 4), 10);
                const totalMinutes = hours * 60 + minutes;

                return {
                    // 날짜 비교는 타임존 영향을 받지 않도록 원본 YYYYMMDD 문자열로 한다
                    ymd: item.checkYmd,
                    checkYmd: new Date(
                        item.checkYmd.replace(
                            /(\d{4})(\d{2})(\d{2})/,
                            '$1-$2-$3'
                        )
                    ),
                    sumWorkTime: totalMinutes,
                    diff: totalMinutes - BASE_WORK_MINUTES
                };
            });

    const calculateTotalRemainWork = (workTimes) =>
        workTimes.reduce((acc, item) => acc + item.diff, 0);

    // 현재 월의 fromDate / toDate (YYYYMMDD)
    const getMonthRange = () => {
        const now = new Date();
        const fromDate =
            `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}01`;
        const toDate =
            `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}` +
            `${new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate()}`;
        return { fromDate, toDate };
    };

    // 오늘(로컬 기준) YYYYMMDD
    const getTodayYmd = () => {
        const now = new Date();
        return `${now.getFullYear()}` +
            `${String(now.getMonth() + 1).padStart(2, '0')}` +
            `${String(now.getDate()).padStart(2, '0')}`;
    };

    // workTimes → { workTimes, total, totalUntilToday }
    //   total           : 이번 달 전체. 오늘 이후에 등록된 반차/반반차 예정까지 반영한 값.
    //   totalUntilToday : 오늘까지만 잘라서 합산. 미래 예정분이 섞이지 않은 "지금 시점" 값.
    const computeTotals = (workTimes) => {
        const todayYmd = getTodayYmd();
        const total = calculateTotalRemainWork(workTimes);
        const totalUntilToday = calculateTotalRemainWork(
            workTimes.filter(item => item.ymd <= todayYmd)
        );
        return { workTimes, total, totalUntilToday };
    };

    const fetchWorkTimes = async () => {
        const { fromDate, toDate } = getMonthRange();
        return getText(TOKEN_URL)
            .then(token => getText(getWorkUrl(fromDate, toDate), {
                Authorization: token.trim(),
                'jwt-value-path': JWT_VALUE_PATH,
            }))
            .then(text => parseWorkTimes(JSON.parse(text)))
            .catch(err => {
                console.error('[NW Calculator]', err);
                return [];
            });
    };

    /* ===============================
     * dom (work-statistics page)
     * =============================== */
    const STAT_ROW_ID = 'nw-calc-stat-row';

    const findSearchRow = () =>
        document.querySelector('.search-wrap');

    const findFormRow = () =>
        document.querySelector('.form-group');

    // 상단 요약 박스(일평균 잔여 시간 / 산정 기간 내 누적 시간)의 본문
    const findSummaryBody = () =>
        document.querySelector('.box.border-box.type1 .box-body');

    // 네이티브 요약 행과 동일한 마크업(label + strong.text-blue, 2-컬럼)으로 생성 → 자연스럽게 녹아듦
    const createStatColumn = (label, value) => `
        <div class="col-6 p-0">
            <div class="form-group row mb-0">
                <label class="form-label type2 col-7 text-right ph-10">
                    <span style="font-weight: bold;">${label}</span>
                </label>
                <div class="row col-5">
                    <strong class="text-blue">${value}</strong>
                </div>
            </div>
        </div>`;

    const createTotalTimeRow = (total, totalUntilToday) => {
        const row = document.createElement('div');
        row.id = STAT_ROW_ID;
        row.className = 'row';
        row.style.marginTop = '8px';
        row.innerHTML =
            createStatColumn('총 추가 근로 시간 (전체)', formatSignedHM(total)) +
            createStatColumn('총 추가 근로 시간 (오늘까지)', formatSignedHM(totalUntilToday));
        return row;
    };

    // 요약 박스를 못 찾을 때를 위한 폴백(기존 단순 박스)
    const createTotalTimeBox = (total, totalUntilToday) => {
        const el = document.createElement('div');
        el.className = 'colwrap-item searchStand p-5';
        el.innerHTML = `
            총 추가 근로 시간 :
            전체 ${formatTime(total)} /
            오늘까지 ${formatTime(totalUntilToday)}
        `;
        return el;
    };
    const formatMinutesToHM = (minutes) => {
        const sign = minutes < 0 ? '-' : '';
        const abs = Math.abs(minutes);
        const h = Math.floor(abs / 60);
        const m = abs % 60;
        return `T ${sign}${h}:${String(m).padStart(2, '0')}`;
    };

    const createDownloadButton = (workTimes) => {
        const button = document.createElement('button');
        button.className = 'btn btn-md line-1'; // 옆의 '검색' 버튼과 동일 스타일
        button.style.marginLeft = '5px';
        button.textContent = 'csv 다운로드';

        button.addEventListener('click', () => {
            const now = new Date();
            const yearMonth =
                  `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;

            const todayYmd = getTodayYmd();

            const csvHeader =
                  '날짜,총 근로 시간(분),차이(분),오늘까지 근로시간(분),오늘까지 차이(분)\n';

            let totalSumWorkTime = 0;
            let totalDiff = 0;
            let totalSumWorkTimeUntilToday = 0;
            let totalDiffUntilToday = 0;

            const csvBody = workTimes
            .map(item => {
                const date = item.checkYmd.toISOString().split('T')[0];

                totalSumWorkTime += item.sumWorkTime;
                totalDiff += item.diff;

                // 오늘 이후(미리 등록해 둔 예정분)는 '오늘까지' 컬럼에서 뺀다
                if (item.ymd > todayYmd) {
                    return `${date},${item.sumWorkTime},${item.diff},,`;
                }

                totalSumWorkTimeUntilToday += item.sumWorkTime;
                totalDiffUntilToday += item.diff;

                return `${date},${item.sumWorkTime},${item.diff},${item.sumWorkTime},${item.diff}`;
            })
            .join('\n');

            // ✅ 합산 (분)
            const footerMinutes =
                  `\n합계(분),${totalSumWorkTime},${totalDiff},` +
                  `${totalSumWorkTimeUntilToday},${totalDiffUntilToday}`;

            // ✅ 합산 (시간)
            const footerHours =
                  `\n합계(시간),` +
                  `${formatMinutesToHM(totalSumWorkTime)},` +
                  `${formatMinutesToHM(totalDiff)},` +
                  `${formatMinutesToHM(totalSumWorkTimeUntilToday)},` +
                  `${formatMinutesToHM(totalDiffUntilToday)}`;

            const csvContent =
                  '﻿' + csvHeader + csvBody + footerMinutes + footerHours;

            const link = document.createElement('a');
            link.href = encodeURI(`data:text/csv;charset=utf-8,${csvContent}`);
            link.download = `work_times_${yearMonth}.csv`;

            document.body.appendChild(link);
            link.click();
            document.body.removeChild(link);
        });

        return button;
    };

    const updateDOM = (workTimes, total, totalUntilToday) => {
        if (document.getElementById(STAT_ROW_ID)) return; // 중복 주입 방지

        findSearchRow()?.appendChild(createDownloadButton(workTimes));

        const summaryBody = findSummaryBody();
        if (summaryBody) {
            // 네이티브 요약 박스 안에 동일 스타일의 행 추가
            summaryBody.appendChild(createTotalTimeRow(total, totalUntilToday));
        } else {
            // 폴백: 기존 단순 박스
            findFormRow()?.appendChild(
                createTotalTimeBox(total, totalUntilToday)
            );
        }
    };

    /* ===============================
     * dom (home widget)
     * =============================== */
    // 홈의 "나의 근로 시간" 위젯(MyWorkingHours)에 총 추가 근로 시간 박스를 주입.
    // Vue 가 위젯을 다시 그려도 사라지지 않도록 주기적으로 보충한다.
    const injectHomeBox = (total, totalUntilToday) => {
        const widget = document.querySelector('[data-widget-component="MyWorkingHours"]');
        if (!widget) return false;

        const content = widget.querySelector('.widget_content');
        if (!content) return false;

        if (content.querySelector(`#${HOME_BOX_ID}`)) return true; // 이미 주입됨

        const titles = content.querySelectorAll('.my_work_hours .title');
        const title = titles[titles.length - 1];
        if (!title) return false;

        const span = document.createElement('span');
        span.id = HOME_BOX_ID;
        span.style.cssText = 'float:right;font-weight:bold';
        span.textContent = `${formatSignedHM(total)} 전체 · ${formatSignedHM(totalUntilToday)} 오늘까지`;
        title.appendChild(span);
        return true;
    };

    /* ===============================
     * main
     * =============================== */
    if (isHomePage) {
        // ---- 홈 페이지 ----
        // 홈 → workplace 는 cross-origin 이라 GM_xmlhttpRequest 가 반드시 필요.
        if (!gmRequest) {
            console.error(
                '[NW Calculator] GM_xmlhttpRequest 를 사용할 수 없습니다.\n' +
                '홈 화면에서 동작하려면 Tampermonkey 에서 스크립트를 "재설치/저장"해 ' +
                '@grant GM_xmlhttpRequest 와 @connect workplace.worksmobile.com 권한을 적용해야 합니다.'
            );
            return;
        }

        const workTimes = await fetchWorkTimes();
        const { total, totalUntilToday } = computeTotals(workTimes);

        console.log('[NW Calculator] Total (whole month):', total);
        console.log('[NW Calculator] Total (until today):', totalUntilToday);

        // 위젯이 렌더링될 때까지 대기 + Vue 재렌더 대비 주기적 보충
        injectHomeBox(total, totalUntilToday);
        setInterval(
            () => injectHomeBox(total, totalUntilToday),
            1000
        );
        return;
    }

    // ---- work-statistics 페이지 (기존 동작) ----
    const workTimes = await fetchWorkTimes();
    const { total, totalUntilToday } = computeTotals(workTimes);

    console.log('Total (whole month):', total);
    console.log('Total (until today):', totalUntilToday);

    const timer = setInterval(() => {
        if (findSummaryBody()) {
            clearInterval(timer);
            updateDOM(workTimes, total, totalUntilToday);
        }
    }, 500);
    setTimeout(() => clearInterval(timer), 15000);

})();
