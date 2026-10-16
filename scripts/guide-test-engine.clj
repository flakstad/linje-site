(require '[linje.sender :as sender]
         '[linje.transport :as transport]
         '[linje.inbound :as inbound]
         '[linje.store :as store]
         '[linje.util :as util]
         '[linje.web :as web]
         '[org.httpkit.server :as http]
         :reload)
(def root (System/getenv "GUIDE_TEST_DIR"))
(def delivery (reify transport/Transport
                (send! [_ _] (throw (ex-info "No outbound transport in guide verification" {})))))
(def sender-instance (sender/open! {:db {:jdbc-url (str "jdbc:sqlite:" root "/engine.sqlite")}
                                    :transport delivery}))
(store/upsert-project! (:ds sender-instance)
                       {:id "guide-verification" :api-key-hash (util/sha256-hex "guide-test-project-token")
                        :api-key-last4 "test" :now-ms (util/now-ms)})
(def inbound-instance (inbound/open! {:ds (:ds sender-instance)
                                     :storage-dir (str root "/messages")
                                     :domain "in.example.test"
                                     :allow-private-webhook-targets? true
                                     :limits {:inline-attachment-max-bytes 0}
                                     :retry {:base-backoff-ms 1 :max-backoff-ms 10}}))
(def handler (web/handler {:sender sender-instance :inbound inbound-instance
                           :token "guide-test-admin-token"
                           :allow-private-webhook-targets? true
                           :portal-auth-code-hash-key "guide-verification-only-auth-key-32-bytes"}))
(def stop-server (http/run-server handler {:port (Integer/parseInt (System/getenv "GUIDE_TEST_PORT")) :ip "127.0.0.1"}))
(println "Guide verification engine listening on loopback; isolated SQLite and no outbound transport")
(flush)
@(promise)
